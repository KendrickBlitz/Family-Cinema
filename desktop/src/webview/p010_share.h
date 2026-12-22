// Cross-device P010 proof. Same adapter only. No web-exposed resource handles.
#pragma once
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <vector>
#include <wrl/client.h>

namespace p010 {
using Microsoft::WRL::ComPtr;
struct Link {
    ComPtr<ID3D11Device> sink;
    ComPtr<ID3D11DeviceContext> sinkCtx;
    ComPtr<ID3D11Texture2D> src, dst, stage;
    ComPtr<IDXGIKeyedMutex> write, read;
    bool open(ID3D11Device* dev, D3D11_TEXTURE2D_DESC d) {
        if (d.Format!=DXGI_FORMAT_P010 || d.SampleDesc.Count!=1) return false;
        ComPtr<IDXGIDevice> dx;
        ComPtr<IDXGIAdapter> adapter;
        if (FAILED(dev->QueryInterface(IID_PPV_ARGS(&dx))) ||
            FAILED(dx->GetAdapter(&adapter)) ||
            FAILED(D3D11CreateDevice(adapter.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,
                D3D11_CREATE_DEVICE_VIDEO_SUPPORT,nullptr,0,D3D11_SDK_VERSION,&sink,nullptr,&sinkCtx))) return false;
        d.ArraySize=1; d.MipLevels=1; d.CPUAccessFlags=0;
        d.Usage=D3D11_USAGE_DEFAULT; d.BindFlags=D3D11_BIND_SHADER_RESOURCE;
        d.MiscFlags=D3D11_RESOURCE_MISC_SHARED_NTHANDLE|D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
        ComPtr<IDXGIResource1> resource;
        ComPtr<ID3D11Device1> receiver;
        HANDLE h=nullptr;
        if (FAILED(dev->CreateTexture2D(&d,nullptr,&src)) || FAILED(src.As(&resource)) ||
            FAILED(sink.As(&receiver)) || FAILED(resource->CreateSharedHandle(nullptr,
                DXGI_SHARED_RESOURCE_READ|DXGI_SHARED_RESOURCE_WRITE,nullptr,&h))) return false;
        auto hr=receiver->OpenSharedResource1(h,IID_PPV_ARGS(&dst));
        CloseHandle(h);
        if (FAILED(hr) || FAILED(src.As(&write)) || FAILED(dst.As(&read))) return false;
        d.BindFlags=d.MiscFlags=0; d.Usage=D3D11_USAGE_STAGING; d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
        return SUCCEEDED(sink->CreateTexture2D(&d,nullptr,&stage));
    }
    bool copy(ID3D11DeviceContext* ctx,ID3D11Texture2D* tex,UINT index) {
        if (write->AcquireSync(0,8)!=S_OK) return false;
        ctx->CopySubresourceRegion(src.Get(),0,0,0,0,tex,index,nullptr);
        if (FAILED(write->ReleaseSync(1)) || read->AcquireSync(1,8)!=S_OK) return false;
        sinkCtx->CopyResource(stage.Get(),dst.Get());
        return SUCCEEDED(read->ReleaseSync(0));
    }
};
inline bool verify(ID3D11Device* dev, ID3D11DeviceContext* ctx) {
    constexpr UINT w=320,h=180;
    D3D11_TEXTURE2D_DESC d{};
    d.Width=w;d.Height=h;d.MipLevels=d.ArraySize=d.SampleDesc.Count=1;
    d.Format=DXGI_FORMAT_P010;d.BindFlags=D3D11_BIND_SHADER_RESOURCE;
    ComPtr<ID3D11Texture2D> input;
    Link test;
    if(FAILED(dev->CreateTexture2D(&d,nullptr,&input))|| !test.open(dev,d))return false;
    std::vector<uint16_t> pixels(w*h*3/2);
    for(int base:{480,64,930,480}){
        for(UINT i=0;i<pixels.size();i++)pixels[i]=uint16_t(((i<w*h?base:507)+i%10)<<6);
        ctx->UpdateSubresource(input.Get(),0,nullptr,pixels.data(),w*2,0);
        if(!test.copy(ctx,input.Get(),0))return false;
        D3D11_MAPPED_SUBRESOURCE map{};
        if (FAILED(test.sinkCtx->Map(test.stage.Get(),0,D3D11_MAP_READ,0,&map)))return false;
        bool ok=true;
        for(UINT j=0;j<h*3/2;j++)if(std::memcmp(static_cast<BYTE*>(map.pData)+j*map.RowPitch,
            pixels.data()+w*j,w*2)!=0) {ok=false;break;}
        test.sinkCtx->Unmap(test.stage.Get(),0);
        if(!ok)return false;
    }
    return true;
}
}
