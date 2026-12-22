# NVIDIA Video Codec API

`nvEncodeAPI.h` is the unmodified header from
[FFmpeg nv-codec-headers n13.0.19.0](https://github.com/FFmpeg/nv-codec-headers/blob/n13.0.19.0/include/ffnvcodec/nvEncodeAPI.h).
The NVIDIA copyright and permissive license are at the top of the file.

SHA-256 `4fe4094541ef0f8a13249d97a8692dc5f835a6e9dd42eeadb3e2f7321d54dc7e`.

The build uses declarations only. The runtime loads the installed driver from
Windows System32. Do not ship a driver DLL with the application.
