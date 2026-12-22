fn main() {
    println!("cargo:rerun-if-changed=rtx/driver-probe.cpp");
    println!("cargo:rerun-if-changed=texture-io.h");
    cc::Build::new()
        .cpp(true)
        .file("rtx/driver-probe.cpp")
        .define("SYNCSTAGE_BUILTIN", "1")
        .flag_if_supported("/std:c++17")
        .flag_if_supported("/EHsc")
        .compile("driver_video");
    println!("cargo:rustc-link-lib=dxgi");
    println!("cargo:rustc-link-lib=d3dcompiler");
    println!("cargo:rerun-if-changed=src/hevc/av1_p010.cpp");
    println!("cargo:rerun-if-changed=third_party/nvcodec/nvEncodeAPI.h");
    cc::Build::new()
        .cpp(true)
        .file("src/hevc/av1_p010.cpp")
        .flag_if_supported("/std:c++17")
        .compile("av1_p010");
    println!("cargo:rerun-if-changed=src/webview/hdr_decode.cpp");
    println!("cargo:rerun-if-changed=src/webview/p010_share.h");
    cc::Build::new()
        .cpp(true)
        .file("src/webview/hdr_decode.cpp")
        .flag_if_supported("/std:c++17")
        .compile("hdr_decode");
    for library in ["mfplat", "mfuuid", "ole32", "strmiids", "d3d11"] {
        println!("cargo:rustc-link-lib={library}");
    }
    compile_hdr_shader("vertex", "vs_4_0");
    compile_hdr_shader("pixel", "ps_4_0");
    compile_hdr_shader("pq_y", "ps_5_0");
    compile_hdr_shader("pq_uv", "ps_5_0");
    println!("cargo:rerun-if-changed=resources/desktop-hdr.hlsl");
    println!("cargo:rerun-if-changed=resources/app.manifest");
    println!("cargo:rerun-if-changed=resources/app.ico");
    winresource::WindowsResource::new()
        .set("ProductName", "SyncStage 3D")
        .set("FileDescription", "SyncStage 3D WebView2 Desktop")
        .set_manifest_file("resources/app.manifest")
        .set_icon("resources/app.ico")
        .compile()
        .expect("compile Windows resources");
}

// Compile on the build machine. The capture host only needs D3D11 at runtime.
fn compile_hdr_shader(entry: &str, target: &str) {
    use std::{ffi::CString, path::PathBuf};
    use windows::{Win32::Graphics::Direct3D::Fxc::D3DCompile, core::PCSTR};
    let source = include_bytes!("resources/desktop-hdr.hlsl");
    let entry_name = CString::new(entry).unwrap();
    let target_name = CString::new(target).unwrap();
    let mut code = None;
    unsafe {
        D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            PCSTR::null(),
            None,
            None,
            PCSTR(entry_name.as_ptr().cast()),
            PCSTR(target_name.as_ptr().cast()),
            0,
            0,
            &mut code,
            None,
        )
        .expect("compile desktop HDR shader");
        let code = code.unwrap();
        let bytes =
            std::slice::from_raw_parts(code.GetBufferPointer().cast::<u8>(), code.GetBufferSize());
        std::fs::write(
            PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join(format!("{entry}.cso")),
            bytes,
        )
        .unwrap();
    }
}
