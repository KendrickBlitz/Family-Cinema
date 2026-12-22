#pragma once
#include <d3d11_4.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <wrl/client.h>
#pragma comment(lib,"d3d11.lib")
using Microsoft::WRL::ComPtr;
inline void checked(HRESULT hr,int line){
    if(FAILED(hr))fprintf(stderr,"D3D surface line %d: ",line);
    winrt::check_hresult(hr);
}
#define check_hresult(expr) checked((expr),__LINE__)
using winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DSurface;

// Keep colour conversion + inference on one adapter. BGRA is only swizzled
// at the existing shared-memory boundary. No intermediate CPU YUV image.
struct Surfaces {
    ComPtr<ID3D11Device> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3D11VideoContext1> vc;
    ComPtr<ID3D11VideoProcessor> vp;
    ComPtr<ID3D11VideoProcessorInputView> iv;
    ComPtr<ID3D11VideoProcessorOutputView> ov;
    ComPtr<ID3D11Texture2D> rgb,yuv,scaled,staging;
    IDirect3DSurface input{nullptr},output{nullptr};
    unsigned w,h,x,y;
    static IDirect3DSurface wrap(ID3D11Texture2D* texture){
        ComPtr<IDXGISurface> surface;
        check_hresult(texture->QueryInterface(IID_PPV_ARGS(&surface)));
        winrt::Windows::Foundation::IInspectable obj{nullptr};
        check_hresult(CreateDirect3D11SurfaceFromDXGISurface(surface.Get(),reinterpret_cast<::IInspectable**>(winrt::put_abi(obj))));
        return obj.as<IDirect3DSurface>();
    }
    void init(unsigned width,unsigned height,unsigned targetW,unsigned targetH,bool shared){
        w=width;h=height;x=targetW;y=targetH;
        check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,
            D3D11_CREATE_DEVICE_BGRA_SUPPORT|D3D11_CREATE_DEVICE_VIDEO_SUPPORT,nullptr,0,D3D11_SDK_VERSION,&dev,nullptr,&ctx));
        ComPtr<ID3D11VideoDevice> vd;
        check_hresult(dev.As(&vd));check_hresult(ctx.As(&vc));
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC c{};
        c.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
        c.InputWidth=c.OutputWidth=w;c.InputHeight=c.OutputHeight=h;
        c.InputFrameRate=c.OutputFrameRate={60,1};
        ComPtr<ID3D11VideoProcessorEnumerator> e;
        check_hresult(vd->CreateVideoProcessorEnumerator(&c,&e));
        check_hresult(vd->CreateVideoProcessor(e.Get(),0,&vp));
        vc->VideoProcessorSetStreamAutoProcessingMode(vp.Get(),0,FALSE);
        vc->VideoProcessorSetStreamColorSpace1(vp.Get(),0,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vc->VideoProcessorSetOutputColorSpace1(vp.Get(),DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
        D3D11_TEXTURE2D_DESC d{};
        d.Width=w;d.Height=h;d.ArraySize=d.MipLevels=d.SampleDesc.Count=1;
        d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
        d.BindFlags=D3D11_BIND_SHADER_RESOURCE|D3D11_BIND_RENDER_TARGET;
        check_hresult(dev->CreateTexture2D(&d,nullptr,&rgb));
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC i{};
        i.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
        check_hresult(vd->CreateVideoProcessorInputView(rgb.Get(),e.Get(),&i,&iv));
        d.Format=DXGI_FORMAT_NV12;d.BindFlags|=D3D11_BIND_RENDER_TARGET;
        check_hresult(dev->CreateTexture2D(&d,nullptr,&yuv));
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC o{};
        o.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
        check_hresult(vd->CreateVideoProcessorOutputView(yuv.Get(),e.Get(),&o,&ov));
        d.Width=x;d.Height=y;d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
        check_hresult(dev->CreateTexture2D(&d,nullptr,&scaled));
        d.Usage=D3D11_USAGE_STAGING;d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;d.BindFlags=0;
        if(!shared)check_hresult(dev->CreateTexture2D(&d,nullptr,&staging));
        input=wrap(yuv.Get());output=wrap(scaled.Get());
    }
    void upload(unsigned char* rgba){
        // The video processor on some drivers only accepts BGRA. The input
        // region belongs exclusively to this worker until the reply.
        const auto mask=_mm_setr_epi8(2,1,0,3,6,5,4,7,10,9,8,11,14,13,12,15);
        for(unsigned j=0;j<w*h;j+=4){
            auto p=reinterpret_cast<__m128i*>(rgba+4*j);
            _mm_storeu_si128(p,_mm_shuffle_epi8(_mm_loadu_si128(p),mask));
        }
        ctx->UpdateSubresource(rgb.Get(),0,nullptr,rgba,w*4,0);
        convert();
    }
    void convert(){
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable=TRUE;stream.pInputSurface=iv.Get();
        check_hresult(vc->VideoProcessorBlt(vp.Get(),ov.Get(),0,1,&stream));
    }
    void download(unsigned char* rgba){
        ctx->CopyResource(staging.Get(),scaled.Get());
        D3D11_MAPPED_SUBRESOURCE m{};
        check_hresult(ctx->Map(staging.Get(),0,D3D11_MAP_READ,0,&m));
        const auto shuf=_mm_setr_epi8(2,1,0,3,6,5,4,7,10,9,8,11,14,13,12,15);
        for(unsigned j=0;j<y;j++){
            auto row=static_cast<unsigned char*>(m.pData)+j*m.RowPitch;
            auto dst=rgba+(w*h+j*x)*4;
            unsigned k=0;
            for(;k+4<=x;k+=4){
                auto p=_mm_loadu_si128(reinterpret_cast<const __m128i*>(row+k*4));
                _mm_storeu_si128(reinterpret_cast<__m128i*>(dst+k*4),_mm_shuffle_epi8(p,shuf));
            }
            for(;k<x;k++){dst[k*4]=row[k*4+2];dst[k*4+1]=row[k*4+1];dst[k*4+2]=row[k*4];dst[k*4+3]=255;}
        }
        ctx->Unmap(staging.Get(),0);
    }
};

#undef check_hresult
