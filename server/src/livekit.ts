import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';

const ROOM_NAME = 'syncstage-theater-main';

function getCredentials() {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const internalHost = process.env.LIVEKIT_INTERNAL_HOST || 'http://127.0.0.1:7880';
  if (!apiKey || !apiSecret) {
    throw new Error('LIVEKIT_API_KEY / LIVEKIT_API_SECRET 未配置');
  }
  return { apiKey, apiSecret, internalHost };
}

export async function createLivekitParticipantToken(params: {
  identity: string;
  name: string;
  canScreenShare: boolean;
}): Promise<string> {
  const { apiKey, apiSecret } = getCredentials();
  const at = new AccessToken(apiKey, apiSecret, {
    identity: params.identity,
    name: params.name,
    ttl: '8h',
  });

  const allowedSources: TrackSource[] = [TrackSource.MICROPHONE];
  if (params.canScreenShare) {
    allowedSources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }

  at.addGrant({
    roomJoin: true,
    room: ROOM_NAME,
    canPublish: true,
    canPublishSources: allowedSources,
    canSubscribe: true,
    canPublishData: true,
  });

  return await at.toJwt();
}

export async function updateLivekitScreenSharePermission(
  identity: string,
  canScreenShare: boolean
): Promise<void> {
  try {
    const { apiKey, apiSecret, internalHost } = getCredentials();
    const client = new RoomServiceClient(internalHost, apiKey, apiSecret);
    const allowedSources: TrackSource[] = [TrackSource.MICROPHONE];
    if (canScreenShare) {
      allowedSources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
    }
    await client.updateParticipant(ROOM_NAME, identity, {
      permission: {
        canPublish: true,
        canPublishSources: allowedSources,
        canSubscribe: true,
        canPublishData: true,
      },
    });
  } catch {
    // 成员尚未连入 LiveKit 语音频道时忽略，下次签发或连入时生效
  }
}

export async function kickFromLivekitRoom(identity: string): Promise<void> {
  try {
    const { apiKey, apiSecret, internalHost } = getCredentials();
    const client = new RoomServiceClient(internalHost, apiKey, apiSecret);
    await client.removeParticipant(ROOM_NAME, identity);
  } catch {
    // 若该成员未加入语音频道则安全忽略
  }
}
