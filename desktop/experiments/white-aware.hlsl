// Lab only. The captured window is linear scRGB, where 1.0 equals 80 nits.
// Only normalize display-referred SDR content embedded in the HDR desktop.
// Absolute PQ or a native scRGB source needs its own content white.
Texture2D<float4> source : register(t0);
cbuffer Display : register(b0) { float referenceWhiteNits; float3 padding; }
float4 pixel(float4 pos : SV_Position) : SV_Target {
    float3 rgb = source.Load(int3(pos.xy,0)).rgb * (80.0 / max(1.0,referenceWhiteNits));
    float luma=max(dot(rgb,float3(.2126,.7152,.0722)),0);
    float low=min(rgb.r,min(rgb.g,rgb.b));
    if(low<0)rgb=lerp(luma.xxx,rgb,luma/max(luma-low,1e-6));
    float peak=max(rgb.r,max(rgb.g,rgb.b));
    // Unit slope at the knee, retaining room for specular detail in 8 bit.
    if(peak>.5)rgb*=(1.0-.5/(1+2*(peak-.5)))/peak;
    rgb=max(rgb,0);
    return float4(lerp(4.5*rgb,1.099*pow(rgb,.45)-.099,step(.018,rgb)),1);
}
