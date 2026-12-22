// Optional isolated NVIDIA RTX Video SDK worker. The desktop app passes a
// duplicated WebView2 mapping and signals ownership over the two stdio pipes.
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <wrl/client.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "../texture-io.h"
#include <nvsdk_ngx.h>
#include <nvsdk_ngx_helpers_vsr.h>

using Microsoft::WRL::ComPtr;
struct Video {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3D11Texture2D> input, output, staging;
    NVSDK_NGX_Parameter* params = nullptr;
    NVSDK_NGX_Handle* vsr = nullptr;
    bool initialized = false;
    ~Video() {
        if (vsr) NVSDK_NGX_D3D11_ReleaseFeature(vsr);
        if (params) NVSDK_NGX_D3D11_DestroyParameters(params);
        if (initialized) NVSDK_NGX_D3D11_Shutdown1(device.Get());
    }

    int init(UINT w, UINT h, UINT x, UINT y, bool shared=false) {
        ComPtr<IDXGIFactory1> factory;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return 1;
        for (UINT n=0; ; ++n) {
            ComPtr<IDXGIAdapter1> adapter;
            if (FAILED(factory->EnumAdapters1(n, &adapter))) return 2;
            DXGI_ADAPTER_DESC1 info{};
            if (FAILED(adapter->GetDesc1(&info)) || info.VendorId != 0x10de) continue;
            if (SUCCEEDED(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
                    shared ? D3D11_CREATE_DEVICE_VIDEO_SUPPORT|D3D11_CREATE_DEVICE_BGRA_SUPPORT : 0,
                    nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, &ctx))) break;
        }
        wchar_t cache[MAX_PATH]{};
        if (!GetTempPathW(MAX_PATH,cache) ||
            NVSDK_NGX_FAILED(NVSDK_NGX_D3D11_Init(0, cache, device.Get()))) return 3;
        initialized = true;
        if (NVSDK_NGX_FAILED(NVSDK_NGX_D3D11_GetCapabilityParameters(&params))) return 4;
        int available = 0;
        if (NVSDK_NGX_FAILED(params->Get(NVSDK_NGX_Parameter_VSR_Available, &available)) || !available) return 5;
        NVSDK_NGX_Feature_Create_Params desc{};
        if (NVSDK_NGX_FAILED(NGX_D3D11_CREATE_VSR_EXT(ctx.Get(), &vsr, params, &desc))) return 6;
        D3D11_TEXTURE2D_DESC d{};
        d.Width=w; d.Height=h; d.MipLevels=d.ArraySize=d.SampleDesc.Count=1;
        d.Format=DXGI_FORMAT_R8G8B8A8_UNORM;
        d.BindFlags=D3D11_BIND_SHADER_RESOURCE|(shared?D3D11_BIND_RENDER_TARGET:0);
        if (FAILED(device->CreateTexture2D(&d,nullptr,&input))) return 7;
        d.Width=x; d.Height=y;
        d.BindFlags |= D3D11_BIND_UNORDERED_ACCESS | D3D11_BIND_RENDER_TARGET;
        if (FAILED(device->CreateTexture2D(&d,nullptr,&output))) return 8;
        if(shared)return 0;
        d.BindFlags=0; d.Usage=D3D11_USAGE_STAGING; d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
        return FAILED(device->CreateTexture2D(&d,nullptr,&staging)) ? 9 : 0;
    }

    // Both inputs and outputs stay on the same D3D11 device. The portable
    // WebView2 adapter below is the only step that needs staging.
    int evaluate(UINT w, UINT h, UINT x, UINT y, UINT quality) {
        NVSDK_NGX_D3D11_VSR_Eval_Params eval{};
        eval.pInput=input.Get(); eval.pOutput=output.Get();
        eval.InputSubrectSize={w,h}; eval.OutputSubrectSize={x,y};
        eval.QualityLevel=static_cast<NVSDK_NGX_VSR_QualityLevel>(quality);
        if (NVSDK_NGX_FAILED(NGX_D3D11_EVALUATE_VSR_EXT(ctx.Get(),vsr,params,&eval))) return 10;
        return 0;
    }

    int run(uint8_t* data, UINT w, UINT h, UINT x, UINT y, UINT quality) {
        ctx->UpdateSubresource(input.Get(), 0, nullptr, data, w*4, 0);
        if(int result=evaluate(w,h,x,y,quality))return result;
        ctx->CopyResource(staging.Get(),output.Get());
        D3D11_MAPPED_SUBRESOURCE frame{};
        if (FAILED(ctx->Map(staging.Get(),0,D3D11_MAP_READ,0,&frame))) return 11;
        auto dst = data+size_t(w)*h*4;
        auto src = static_cast<const uint8_t*>(frame.pData);
        for (UINT row=0;row<y;++row) memcpy(dst+row*x*4,src+row*frame.RowPitch,x*4);
        ctx->Unmap(staging.Get(),0);
        return 0;
    }
};

#ifndef SYNCSTAGE_GPU_TEST
int main(int argc, char** argv) {
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_APPLICATION_DIR);
    if (argc == 2 && !std::strcmp(argv[1], "--self-test")) {
        // Exercise real NGX inference and readback before promoting a download.
        constexpr UINT w=640, h=360, x=960, y=540;
        Video video;
        if (int rc=video.init(w,h,x,y)) return rc;
        std::vector<uint32_t> pixels(w*h+x*y,0);
        for (UINT row=0;row<h;row++)
            for (UINT col=0;col<w;col++)
                pixels[row*w+col]=col<w/2 ? 0xff202020u : 0xffdcdcdcu;
        if (int rc=video.run(reinterpret_cast<uint8_t*>(pixels.data()),w,h,x,y,1)) return rc;
        auto center=pixels.data()+w*h+(y/2)*x;
        if ((center[x/4]&255)>96 || (center[3*x/4]&255)<144) return 12;
        std::puts("SyncStage-VSR-OK");
        return 0;
    }
    auto in=GetStdHandle(STD_INPUT_HANDLE), out=GetStdHandle(STD_OUTPUT_HANDLE);
    struct Config { uint64_t mapping; UINT w,h,x,y; } c{};
    DWORD n=0;
    if (!ReadFile(in,&c,sizeof(c),&n,nullptr) || n!=sizeof(c)) return 1;
    const auto [handle,w,h,x,y]=c;
    if (w<128 || h<128 || x<w || y<h || x>2560 || y>2560 || x*y>3686400 || w*h>2073600) return 2;
    auto mapping=reinterpret_cast<HANDLE>(handle);
    auto data=!handle?nullptr:static_cast<uint8_t*>(MapViewOfFile(mapping,FILE_MAP_WRITE,0,0,(w*h+x*y)*4));
    if(handle)CloseHandle(mapping);
    if (handle && !data) return 3;
    sr::IO io;
    Video video;
    uint8_t status=static_cast<uint8_t>(video.init(w,h,x,y,!handle));
    if (!status && !handle && !io.init(video.device.Get()))return 50;
    while (WriteFile(out,&status,1,&n,nullptr) && n==1 && !status) {
        uint8_t level;
        if (!ReadFile(in,&level,1,&n,nullptr) || n!=1 || level<1 || level>4) break;
        status=static_cast<uint8_t>(handle ? video.run(data,w,h,x,y,level) :
              io.run(in,video.input.Get(),video.output.Get(),[&]{return video.evaluate(w,h,x,y,level);}));
    }
    if(data)UnmapViewOfFile(data);
    return status;
}
#endif
