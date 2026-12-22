// Isolated same-adapter D3D11 producer -> NGX -> consumer. No WebView surface assumed.
#define SYNCSTAGE_GPU_TEST
#include "worker.cpp"
#include <algorithm>
#include <chrono>
#include <vector>
#include <stdexcept>
#include <string>
static void check(HRESULT hr){
    if(hr!=S_OK)throw std::runtime_error("D3D11 error "+std::to_string(unsigned(hr)));
}
struct Shared {
    ComPtr<ID3D11Texture2D> peer;
    ComPtr<IDXGIKeyedMutex> localLock,peerLock;
    void create(Video& v,ID3D11Device* consumer,ComPtr<ID3D11Texture2D>& local){
        D3D11_TEXTURE2D_DESC d{};local->GetDesc(&d);
        d.MiscFlags=D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
        d.BindFlags|=D3D11_BIND_RENDER_TARGET;
        check(v.device->CreateTexture2D(&d,nullptr,local.ReleaseAndGetAddressOf()));
        ComPtr<IDXGIResource> res;check(local.As(&res));
        HANDLE key{};check(res->GetSharedHandle(&key));
        check(consumer->OpenSharedResource(key,IID_PPV_ARGS(&peer)));
        check(local.As(&localLock));check(peer.As(&peerLock));
    }
};
int main() try {
    constexpr UINT w=1280,h=720,x=1920,y=1080,bytes=w*h*4;
    std::vector<unsigned char> src(bytes*12),out(bytes+x*y*4);
    auto f=fopen("sample.rgba","rb");
    if(!f||fread(src.data(),1,src.size(),f)!=src.size())return 1;
    fclose(f);
    Video v;
    if(int e=v.init(w,h,x,y))return e;
    ComPtr<IDXGIDevice> dx;check(v.device.As(&dx));
    ComPtr<IDXGIAdapter> adapter;check(dx->GetAdapter(&adapter));
    ComPtr<ID3D11Device> app;
    ComPtr<ID3D11DeviceContext> ctx;
    check(D3D11CreateDevice(adapter.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,0,nullptr,0,
        D3D11_SDK_VERSION,&app,nullptr,&ctx));
    D3D11_TEXTURE2D_DESC d{};v.input->GetDesc(&d);
    ComPtr<ID3D11Texture2D> frames[12],screen,readback,pixel;
    for(UINT i=0;i<12;i++){
        D3D11_SUBRESOURCE_DATA data{src.data()+i*bytes,w*4,0};
        check(app->CreateTexture2D(&d,&data,&frames[i]));
    }
    v.output->GetDesc(&d);check(app->CreateTexture2D(&d,nullptr,&screen));
    v.staging->GetDesc(&d);check(app->CreateTexture2D(&d,nullptr,&readback));
    d.Width=d.Height=1;check(app->CreateTexture2D(&d,nullptr,&pixel));
    const D3D11_BOX crop{0,0,0,1,1,1};
    auto fence=[&](){
        ctx->CopySubresourceRegion(pixel.Get(),0,0,0,0,screen.Get(),0,&crop);
        D3D11_MAPPED_SUBRESOURCE m{};
        check(ctx->Map(pixel.Get(),0,D3D11_MAP_READ,0,&m));
        ctx->Unmap(pixel.Get(),0);
    };
    auto input=v.input,output=v.output;
    Shared a,b;
    a.create(v,app.Get(),v.input);
    b.create(v,app.Get(),v.output);
    auto sharedIn=v.input,sharedOut=v.output;
    std::vector<unsigned char> ref(x*y*4);
    for(bool share:{false,true,true,false}){
        v.input=share?sharedIn:input;v.output=share?sharedOut:output;
        std::vector<double> timings;
        for(int i=0;i<144;i++){
            using Clock=std::chrono::steady_clock;
            if(!share)memcpy(out.data(),src.data()+bytes*(i%12),bytes);
            auto start=Clock::now();
            if(share){
                check(a.peerLock->AcquireSync(0,1000));
                ctx->CopyResource(a.peer.Get(),frames[i%12].Get());
                check(a.peerLock->ReleaseSync(1));
                check(a.localLock->AcquireSync(1,1000));
                check(b.localLock->AcquireSync(0,1000));
                if(int e=v.evaluate(w,h,x,y,3))return e;
                check(a.localLock->ReleaseSync(0));
                check(b.localLock->ReleaseSync(1));
                check(b.peerLock->AcquireSync(1,1000));
                ctx->CopyResource(screen.Get(),b.peer.Get());
                check(b.peerLock->ReleaseSync(0));
            }else{
                if(int e=v.run(out.data(),w,h,x,y,3))return e;
                ctx->UpdateSubresource(screen.Get(),0,nullptr,out.data()+bytes,4*x,0);
            }
            fence();
            if(i>=24)timings.push_back(std::chrono::duration<double,std::milli>(Clock::now()-start).count());
        }
        std::sort(timings.begin(),timings.end());
        ctx->CopyResource(readback.Get(),screen.Get());
        D3D11_MAPPED_SUBRESOURCE m{};
        check(ctx->Map(readback.Get(),0,D3D11_MAP_READ,0,&m));
        double error=0,sum=0;
        for(UINT j=0;j<y;j++)for(UINT i=0;i<4*x;i++){
            if(i%4==3)continue;
            auto px=static_cast<unsigned char*>(m.pData)[j*m.RowPitch+i];
            auto &target=ref[j*4*x+i];
            if(!share)target=px;
            sum+=px;error+=abs(int(px)-target);
        }
        ctx->Unmap(readback.Get(),0);
        printf("%s median %.3f p95 %.3f ms mean %.3f RGB_MAE %.5f\n",share?"shared":"RGBA",timings[60],timings[114],sum/(x*y*3),error/(x*y*3));
        if(sum==0||error/(x*y*3)>1)return 18;
    }
    return 0;
}catch(const std::exception& e){fprintf(stderr,"%s\n",e.what());return 20;}
