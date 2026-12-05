use std::path::Path;

use windows::Win32::System::Com::{
  CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::UI::Shell::{
  FOF_NOERRORUI, FOF_NOCONFIRMATION, FOF_SILENT, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation,
  IFileOperation, IShellItem, SHCreateItemFromParsingName,
};
use windows::core::HSTRING;

use crate::application::error::{AppError, AppResult};

struct Apartment;

impl Drop for Apartment {
  fn drop(&mut self) {
    // Balances the successful initialization on this worker thread.
    unsafe { CoUninitialize() };
  }
}

pub fn move_file(path: &Path) -> AppResult<()> {
  let error = |message: windows::core::Error| AppError::SongFile(message.to_string());
  let source = HSTRING::from(path.as_os_str());
  // The Shell objects live on this thread and are dropped before the apartment.
  unsafe {
    CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(error)?;
    let _apartment = Apartment;
    let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(error)?;
    operation
      .SetOperationFlags(FOFX_RECYCLEONDELETE | FOFX_EARLYFAILURE | FOF_NOERRORUI | FOF_NOCONFIRMATION | FOF_SILENT)
      .map_err(error)?;
    let item: IShellItem = SHCreateItemFromParsingName(&source, None).map_err(error)?;
    operation.DeleteItem(&item, None).map_err(error)?;
    operation.PerformOperations().map_err(error)?;
    if operation.GetAnyOperationsAborted().map_err(error)?.as_bool() {
      return Err(AppError::SongFile("Windows could not move the file to the Recycle Bin".into()));
    }
  }
  match path.symlink_metadata() {
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
    Err(error) => Err(AppError::SongFile(error.to_string())),
    Ok(_) => Err(AppError::SongFile("The file is still in its original folder".into())),
  }
}
