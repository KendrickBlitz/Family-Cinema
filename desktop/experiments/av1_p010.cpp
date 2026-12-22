// Isolated 1080p60 encoder exerciser, synthetic data only.
// cl /O2 /EHsc /std:c++17 desktop/experiments/av1_p010.cpp d3d11.lib
#include "../src/hevc/av1_p010.cpp"
#include <wrl/client.h>
#include <cstdio>
#include <chrono>
#include <vector>
using Microsoft::WRL::ComPtr;
int main(int argc, char** argv) {
    if (argc!=2) return 1;
    ComPtr<ID3D11Device> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    if(FAILED(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,
        D3D11_CREATE_DEVICE_VIDEO_SUPPORT,nullptr,0,D3D11_SDK_VERSION,&dev,nullptr,&ctx)))return 2;
    constexpr unsigned w=1920,h=1080;
    D3D11_TEXTURE2D_DESC d{};
    d.Width=w;d.Height=h;d.ArraySize=d.MipLevels=d.SampleDesc.Count=1;
    d.Format=DXGI_FORMAT_P010;d.BindFlags=D3D11_BIND_RENDER_TARGET;
    ComPtr<ID3D11Texture2D> tex;
    if(FAILED(dev->CreateTexture2D(&d,nullptr,&tex)))return 3;
    Encoder e;
    int rc=e.init(dev.Get(),tex.Get(),60,5000000);
    if(rc){std::printf("initialize %d\n",rc);return 4;}
    std::vector<uint16_t> data(w*h*3/2,512u<<6);
    std::vector<uint8_t> bytes(2*1024*1024);
    FILE* f=nullptr;
    if(fopen_s(&f,argv[1],"wb"))return 5;
    double total=0;
    using Clock=std::chrono::steady_clock;
    for(unsigned n=0;n<180;n++){
        for(unsigned y=0;y<h;y++)for(unsigned x=0;x<w;x++){
            unsigned bar=x/(w/10);
            unsigned luma=y<h/2?480+bar:64+((x+n*13+y/2)%875);
            data[y*w+x]=uint16_t(luma<<6);
        }
        ctx->UpdateSubresource(tex.Get(),0,nullptr,data.data(),w*2,0);
        uint32_t length=0;
        const auto start=Clock::now();
        rc=e.encode(bytes.data(),(uint32_t)bytes.size(),&length);
        total+=std::chrono::duration<double,std::milli>(Clock::now()-start).count();
        if(rc){std::printf("frame %u: %d\n",n,rc);return 6;}
        if(fwrite(bytes.data(),1,length,f)!=length)return 7;
    }
    fclose(f);
    std::printf("180 frames: %.2f ms/frame (encode + output only)\n",total/180);
}
