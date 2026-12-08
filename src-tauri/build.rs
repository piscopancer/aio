fn main() {
  // Regenerate the embedded app and tray icon when the bundled icon files change.
  println!("cargo:rerun-if-changed=icons");
  // Rebuild the embedded migration list when a migration is added or removed.
  println!("cargo:rerun-if-changed=migrations");
  // the manifest goes in through the linker instead of a resource, so test binaries get Common Controls v6 too
  // and do not fail to start with STATUS_ENTRYPOINT_NOT_FOUND on Windows
  let mut attributes = tauri_build::Attributes::new();
  if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows-app-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
  }
  tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
