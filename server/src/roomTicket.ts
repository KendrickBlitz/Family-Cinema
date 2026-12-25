import {createHash} from 'node:crypto';

// The bearer value is issued once. Only its lookup digest belongs in room state.
export function ticketDigest(token:unknown){
  return typeof token==='string' && /^[\w-]{43}$/.test(token)
    ? createHash('sha256').update(token).digest('hex') : '';
}
