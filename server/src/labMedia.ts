import { AccessToken, RoomServiceClient, TokenVerifier, TrackSource } from 'livekit-server-sdk';
import type { ApprovedSession } from './types.js';

function permission(share: boolean) {
  const sources = [TrackSource.MICROPHONE];
  if (share) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  return {canPublish:true, canSubscribe:true, canPublishData:true, canPublishSources:sources};
}

export function labMedia(url: string, internal: string, key: string, secret: string) {
  if (!url.startsWith('wss://') || !internal || !key || !secret) throw Error('Missing lab media config');
  const admin = new RoomServiceClient(internal,key,secret);
  const verifier = new TokenVerifier(key,secret);
  return {
    url,
    async token(room:string, member:ApprovedSession) {
      const jwt = new AccessToken(key,secret,{identity:member.userId,name:member.nickname,ttl:'10m'});
      jwt.addGrant({roomJoin:true, room, ...permission(member.canScreenShare)});
      return jwt.toJwt();
    },
    // Caddy checks each new signaling handshake, including LiveKit-refreshed tokens.
    async claims(token:string) {
      const claims = await verifier.verify(token,0) as {sub?:string; video?:{room?:string; roomJoin?:boolean; canPublishSources?:string[]}};
      const video = claims.video;
      if (!video?.roomJoin || !video.room || !claims.sub || !video.canPublishSources?.length) return;
      return {room:video.room, userId:claims.sub, share:video.canPublishSources.includes('screen_share')};
    },
    async update(room:string,member:ApprovedSession) {
      await admin.updateParticipant(room,member.userId,{permission:permission(member.canScreenShare)});
    },
    remove:(room:string,userId:string)=>admin.removeParticipant(room,userId),
    close:(room:string)=>admin.deleteRoom(room),
  };
}
