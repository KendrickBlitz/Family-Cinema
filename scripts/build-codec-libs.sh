#!/usr/bin/env bash
# From an x64 MSVC developer prompt with Git Bash and GNU make.
# Pass a pristine FFmpeg 9.1 source path, a separate build dir and prefix.
set -eu
src=$(cd "$1" && pwd)
mkdir -p "$2" "$3"
prefix=$(cd "$3" && pwd)
cd "$2"
if test -f config.h; then
    echo "Use a fresh build directory to prevent reuse of stale MSVC objects." >&2
    exit 1
fi
# The Chinese-only MSVC distribution has no en-US resource DLL.
sed -e 's/\^Microsoft/Microsoft/g' -e "s/grep -q Linker/grep -Eq 'Linker|链接器'/g" "$src/configure" > "$src/configure-syncstage"
bash "$src/configure-syncstage" --toolchain=msvc --arch=x86_64 --target-os=win64 --prefix="$prefix" \
  --disable-everything --disable-autodetect --disable-programs --disable-doc --disable-network \
  --disable-avformat --disable-avdevice --disable-avfilter --disable-swresample --disable-swscale \
  --disable-debug --disable-static --enable-shared --disable-x86asm --disable-gpl --disable-nonfree \
  --enable-d3d11va --enable-decoder=av1,hevc --enable-hwaccel=av1_d3d11va,av1_d3d11va2,hevc_d3d11va,hevc_d3d11va2
grep -q '^#define CONFIG_AV1_D3D11VA2_HWACCEL 1' config_components.h
grep -q '^#define CONFIG_HEVC_D3D11VA2_HWACCEL 1' config_components.h
# Resource compiler may read a localized compiler banner using another code page.
sed -i 's/^#define CC_IDENT .*/#define CC_IDENT "Microsoft Visual C++"/' config.h
make -j8 install
