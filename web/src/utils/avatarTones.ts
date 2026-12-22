// Index order is part of the avatar saved on the device and sent to the room.
export const skinTones=['#ffe1c5','#ffd1ab','#efb38c','#cd8e6b','#a76950','#754637'];
export const hairColors=['#282738','#562b23','#99523b','#e3ad68','#6d77a8','#cd799b'];

// Vintage avatars only supplied the haircut. Keep their four combinations
// available when joining a room with no face preferences.
export function avatarDefaults(style:number) {
  const base=style&3;
  return {
    faceShape:base,skinTone:[1,2,1,3][base],hairColor:base===1?1:0,
    eyes:[0,1,2,0][base],brows:base,mouth:0,eyeSpacing:0,eyeHeight:0
  };
}
