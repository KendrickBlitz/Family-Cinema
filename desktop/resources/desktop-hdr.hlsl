// Desktop Duplication on an HDR output can return linear scRGB even when the
// application requests BGRA8. Compress highlights into the SDR capture range.
Texture2D<float4> desktop : register(t0);

// FP16 scRGB, 1.0 = 80 absolute nits. No SDR contrast expansion.
SamplerState linearClamp : register(s0);
cbuffer Output : register(b1) { float2 invSize; float2 reserved; }
float3 yuv2020(float2 pos) {
    float3 rgb=desktop.SampleLevel(linearClamp,pos*invSize,0).rgb;
    float3 n=mul(float3x3(.627404,.329283,.043313,
                          .069097,.919540,.011363,
                          .016391,.088013,.895596),rgb)*.008;
    float3 p=pow(saturate(n),2610./16384.);
    float3 pq=pow((.8359375+18.8515625*p)/(1.+18.6875*p),2523./32.);
    float y=dot(pq,float3(.2627,.6780,.0593));
    return float3(y,(pq.b-y)/1.8814,(pq.r-y)/1.4746);
}
float pq_y(float4 pos:SV_Position):SV_Target {
    return round(64.+876.*yuv2020(pos.xy).x)*(64./65535.);
}
float2 pq_uv(float4 pos:SV_Position):SV_Target {
    float2 origin=floor(pos.xy)*2.;
    float2 c=(yuv2020(origin+float2(.5,.5)).yz+yuv2020(origin+float2(1.5,.5)).yz+
              yuv2020(origin+float2(.5,1.5)).yz+yuv2020(origin+float2(1.5,1.5)).yz)*.25;
    return round(512.+896.*c)*(64./65535.);
}

float4 vertex(uint id : SV_VertexID) : SV_Position {
    return float4(id == 2 ? 3 : -1, id == 1 ? 3 : -1, 0, 1);
}

// Desktop SDR white is user configurable. Only use this for captured
// scRGB desktops, never for decoded PQ or HLG frames.
cbuffer Display : register(b0) { float referenceWhiteNits; float3 padding; }
float4 pixel(float4 pos : SV_Position) : SV_Target {
    float3 rgb = desktop.Load(int3(pos.xy,0)).rgb * (80. / (referenceWhiteNits>=60.?referenceWhiteNits:80.));
    float luma=max(dot(rgb,float3(.2126,.7152,.0722)),0);
    float low=min(rgb.r,min(rgb.g,rgb.b));
    if(low<0)rgb=lerp(luma.xxx,rgb,luma/max(luma-low,1e-6));
    float peak=max(rgb.r,max(rgb.g,rgb.b));
    if(peak>.5)rgb*=(1.0-.5/(1+2*(peak-.5)))/peak;
    rgb=max(rgb,0);
    return float4(lerp(4.5*rgb,1.099*pow(rgb,.45)-.099,step(.018,rgb)),1);
}
