import { AccessToken, RoomServiceClient, TokenVerifier, TrackSource } from 'livekit-server-sdk';
import type { ApprovedSession } from './types.js';

function permission(share: boolean) {
  const sources = [TrackSource.MICROPHONE];
  if (share) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  return {canPublish:true, canSubscribe:true, canPublishData:true, canPublishSources:sources};
}

function mediaEndpoint(raw:string,publicSignal:boolean){
  if(!raw||!URL.canParse(raw)||/[\s\\?#@]/.test(raw))return false;
  const {protocol,hostname}=new URL(raw);
  if(publicSignal)return raw.startsWith('wss://')&&protocol==='wss:';
  if(raw.startsWith('https://'))return true;
  // Compose service names and private addresses on the operator's isolated network.
  return raw.startsWith('http://')&&(/^[a-z][a-z0-9_-]*$/.test(hostname)||
    /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+(?:\.\d+){1,2}$/.test(hostname)||
    hostname==='[::1]'||/^\[f[cd][0-9a-f]{2}:/.test(hostname));
}

export function labMedia(url: string, internal: string, key: string, secret: string) {
  if (!mediaEndpoint(url,true)||!mediaEndpoint(internal,false)||!key||!secret)throw Error('Invalid lab media config');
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
      const sources=video.canPublishSources;
      if(!Array.isArray(sources)||!sources.includes('microphone')||
          sources.some(s=>!['microphone','screen_share','screen_share_audio'].includes(s))||
          sources.includes('screen_share')!==sources.includes('screen_share_audio'))return;
      return {room:video.room, userId:claims.sub, share:sources.includes('screen_share')};
    },
    async update(room:string,member:ApprovedSession) {
      await admin.updateParticipant(room,member.userId,{permission:permission(member.canScreenShare)});
    },
    async remove(room:string,userId:string){
      try{await admin.removeParticipant(room,userId)}
      catch(e){
        // With no active publisher there is nothing left to remove. Admission
        // still checks the new grant before allowing any future connection.
        if(!(e instanceof Error&&'code' in e&&e.code==='not_found'))throw e;
      }
    },
    close:(room:string)=>admin.deleteRoom(room),
  };
}
