use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::ptr;

use image::RgbaImage;
use windows::Win32::Foundation::{COLORREF, GlobalFree, HWND, POINT, SIZE};
use windows::Win32::Graphics::Gdi::{BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateDIBSection, DIB_RGB_COLORS, DeleteObject};
use windows::Win32::System::Com::{
  CLSCTX_INPROC_SERVER, CoCreateInstance, DVASPECT_CONTENT, FORMATETC, IDataObject, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows::Win32::System::Ole::{CF_HDROP, DROPEFFECT_COPY, IDropSource, OleInitialize, OleUninitialize};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::Shell::{
  CLSID_DragDropHelper, DROPFILES, DSH_ALLOWDROPDESCRIPTIONTEXT, IDragSourceHelper2, SHCreateDataObject, SHDRAGIMAGE,
  SHDoDragDrop,
};
use windows::Win32::UI::WindowsAndMessaging::{
  AllowSetForegroundWindow, GetForegroundWindow, GetShellWindow, GetSystemMetrics, GetWindowThreadProcessId,
  SM_SWAPBUTTON,
};
use windows_core::BOOL;

/// Runs the Windows file drag on the window thread while the initiating button is still down.
pub fn drag_files(window: HWND, paths: &[PathBuf], preview: RgbaImage) -> windows_core::Result<()> {
  // SAFETY: this runs on the live window thread. A successful OLE initialization is balanced on that same thread.
  unsafe {
    let button = if GetSystemMetrics(SM_SWAPBUTTON) == 0 { VK_LBUTTON } else { VK_RBUTTON };
    if GetAsyncKeyState(i32::from(button.0)) >= 0 {
      return Ok(());
    }
    OleInitialize(None)?;
    let result = file_data(paths).and_then(|data| {
      let _ = attach_preview(&data, preview);
      allow_shell_activation(window);
      SHDoDragDrop(Some(window), &data, None::<&IDropSource>, DROPEFFECT_COPY).map(|_| ())
    });
    OleUninitialize();
    result
  }
}

fn attach_preview(data: &IDataObject, mut preview: RgbaImage) -> windows_core::Result<()> {
  let width = preview.width() as i32;
  let height = preview.height() as i32;
  for pixel in preview.pixels_mut() {
    pixel.0.swap(0, 2);
  }
  let info = BITMAPINFO {
    bmiHeader: BITMAPINFOHEADER {
      biSize: size_of::<BITMAPINFOHEADER>() as u32,
      biWidth: width,
      biHeight: -height,
      biPlanes: 1,
      biBitCount: 32,
      biCompression: BI_RGB.0,
      ..Default::default()
    },
    ..Default::default()
  };
  // SAFETY: OLE is initialized on this thread. The top-down DIB has exactly four bytes per pixel.
  unsafe {
    let helper: IDragSourceHelper2 = CoCreateInstance(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER)?;
    helper.SetFlags(DSH_ALLOWDROPDESCRIPTIONTEXT.0 as u32)?;
    let mut bits = ptr::null_mut();
    let bitmap = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
    if bits.is_null() {
      let _ = DeleteObject(bitmap.into());
      return Err(windows_core::Error::from_hresult(windows::Win32::Foundation::E_POINTER));
    }
    let pixels = preview.as_raw();
    ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast::<u8>(), pixels.len());
    // The drag image manager takes ownership of the bitmap at this call.
    helper.InitializeFromBitmap(
      &SHDRAGIMAGE {
        sizeDragImage: SIZE { cx: width, cy: height },
        ptOffset: POINT { x: width - 4, y: height - 4 },
        hbmpDragImage: bitmap,
        crColorKey: COLORREF(u32::MAX),
      },
      data,
    )
  }
}

fn allow_shell_activation(source: HWND) {
  // SAFETY: the window handles are only queried, and the process ID output is writable.
  unsafe {
    if GetForegroundWindow() != source {
      return;
    }
    let shell = GetShellWindow();
    let mut shell_process = 0;
    if !shell.0.is_null() && GetWindowThreadProcessId(shell, Some(&mut shell_process)) != 0 && shell_process != 0 {
      // Let the taskbar activate the window under the pointer during the drag.
      let _ = AllowSetForegroundWindow(shell_process);
    }
  }
}

fn file_data(paths: &[PathBuf]) -> windows_core::Result<IDataObject> {
  let names: Vec<u16> = paths
    .iter()
    .flat_map(|path| path.as_os_str().encode_wide().chain([0]))
    .chain([0])
    .collect();
  let header = DROPFILES { pFiles: size_of::<DROPFILES>() as u32, fWide: BOOL(1), ..Default::default() };
  let format = FORMATETC {
    cfFormat: CF_HDROP.0,
    ptd: ptr::null_mut(),
    dwAspect: DVASPECT_CONTENT.0 as u32,
    lindex: -1,
    tymed: TYMED_HGLOBAL.0 as u32,
  };

  // SAFETY: the movable HGLOBAL owns a DROPFILES header and its double-NUL-terminated UTF-16 paths.
  unsafe {
    let data: IDataObject = SHCreateDataObject(None, None, None::<&IDataObject>)?;
    let memory = GlobalAlloc(GMEM_MOVEABLE, size_of::<DROPFILES>() + size_of_val(names.as_slice()))?;
    let bytes = GlobalLock(memory).cast::<u8>();
    if bytes.is_null() {
      let error = windows_core::Error::from_thread();
      let _ = GlobalFree(Some(memory));
      return Err(error);
    }
    bytes.cast::<DROPFILES>().write(header);
    ptr::copy_nonoverlapping(names.as_ptr(), bytes.add(size_of::<DROPFILES>()).cast::<u16>(), names.len());
    let _ = GlobalUnlock(memory);
    let medium = STGMEDIUM {
      tymed: format.tymed,
      u: STGMEDIUM_0 { hGlobal: memory },
      ..Default::default()
    };
    // On success the data object owns the memory until the drop target is finished with it.
    if let Err(error) = data.SetData(&format, &medium, true) {
      let _ = GlobalFree(Some(memory));
      return Err(error);
    }
    Ok(data)
  }
}
