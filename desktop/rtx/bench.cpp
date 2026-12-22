// Build only as a local test, never packed. Feed 12 tightly packed 720p RGBA frames.
#define SYNCSTAGE_GPU_TEST
#include "worker.cpp"
#include <chrono>
#include <vector>
#include <algorithm>
using Clock=std::chrono::steady_clock;
int main(){
    constexpr unsigned w=1280,h=720,x=1920,y=1080,bytes=w*h*4;
    std::vector<unsigned char> source(bytes*12),buffer(bytes+x*y*4);
    FILE* f=fopen("sample.rgba","rb");
    if(!f||fread(source.data(),1,source.size(),f)!=source.size())return 1;
    fclose(f);
    Video v;
    if(int e=v.init(w,h,x,y))return e;
    std::vector<ComPtr<ID3D11Texture2D>> frames(12);
    D3D11_TEXTURE2D_DESC d{}; v.input->GetDesc(&d);
    for(int i=0;i<12;i++){
        D3D11_SUBRESOURCE_DATA p{source.data()+bytes*i,w*4,0};
        if(FAILED(v.device->CreateTexture2D(&d,&p,&frames[i])))return 11;
    }
    D3D11_QUERY_DESC q{D3D11_QUERY_EVENT,0};
    ComPtr<ID3D11Query> done;
    if(FAILED(v.device->CreateQuery(&q,&done)))return 12;
    ComPtr<ID3D11Texture2D> pixel;
    v.staging->GetDesc(&d); d.Width=d.Height=1;
    if(FAILED(v.device->CreateTexture2D(&d,nullptr,&pixel)))return 15;
    const D3D11_BOX crop{0,0,0,1,1,1};
    auto fence=[&](){
        v.ctx->CopySubresourceRegion(pixel.Get(),0,0,0,0,v.output.Get(),0,&crop);
        D3D11_MAPPED_SUBRESOURCE m{};
        if(FAILED(v.ctx->Map(pixel.Get(),0,D3D11_MAP_READ,0,&m)))return false;
        v.ctx->Unmap(pixel.Get(),0);
        return true;
    };
    for(int mode:{1,0,2,0,1}){
        bool gpu=mode!=0;
        std::vector<double> ms;
        for(int i=0;i<144;i++){
            v.input=frames[i%12];
            if(!gpu)memcpy(buffer.data(),source.data()+(i%12)*bytes,bytes);
            const auto start=Clock::now();
            if(gpu){
                if(int e=v.evaluate(w,h,x,y,3))return e;
                if(mode==1){
                    if(!fence())return 16;
                }else{
                v.ctx->End(done.Get()); v.ctx->Flush();
                HRESULT hr;
                while((hr=v.ctx->GetData(done.Get(),nullptr,0,D3D11_ASYNC_GETDATA_DONOTFLUSH))==S_FALSE){
                    if(Clock::now()-start>std::chrono::seconds(3))return 13;
                    SwitchToThread();
                }
                if(FAILED(hr))return 14;
                }
            }else if(int e=v.run(buffer.data(),w,h,x,y,3))return e;
            if(i>=24)ms.push_back(std::chrono::duration<double,std::milli>(Clock::now()-start).count());
        }
        std::sort(ms.begin(),ms.end());
        printf("%s median %.3f ms p95 %.3f ms\n",mode==1?"pixel":mode==2?"poll":"roundtrip",ms[60],ms[114]);
    }
    const auto start=Clock::now();
    for(int i=0;i<240;i++){
        v.input=frames[i%12];
        if(int e=v.evaluate(w,h,x,y,3))return e;
    }
    if(!fence())return 16;
    printf("batch throughput %.3f ms/frame\n",std::chrono::duration<double,std::milli>(Clock::now()-start).count()/240);
}
