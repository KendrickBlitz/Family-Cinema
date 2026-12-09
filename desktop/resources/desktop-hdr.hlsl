// Desktop Duplication on an HDR output can return linear scRGB even when the
// application requests BGRA8. Compress highlights into the SDR capture range.
Texture2D<float4> desktop : register(t0);

float4 vertex(uint id : SV_VertexID) : SV_Position {
    return float4(id == 2 ? 3 : -1, id == 1 ? 3 : -1, 0, 1);
}

float4 pixel(float4 pos : SV_Position) : SV_Target {
    float3 rgb = max(desktop.Load(int3(pos.xy, 0)).rgb, 0);
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    if (peak > 0.75) {
        rgb *= (1 - 0.25 / (1 + 4 * (peak - 0.75))) / peak;
    }
    return float4(max(0, 1.099 * pow(rgb, 0.45) - 0.099) * step(0.018, rgb)
        + 4.5 * rgb * (1 - step(0.018, rgb)), 1);
}
