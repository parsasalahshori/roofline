import { googleKey } from '../measure/lift/googleTiles.ts';

/** True when this build was made without a MapTiler key (an empty or blank one is none): the street map is the basic one. */
export function noMaptilerKey(): boolean {
  return (import.meta.env.VITE_MAPTILER_KEY ?? '').trim() === '';
}

/**
 * True when the roof photo is the basic one: neither a Google key (the sharpest photos) nor a MapTiler key is in the
 * build. It only reports what mapStyle.ts and lift/googleTiles.ts already decide on; it changes nothing they pick.
 */
export function noRoofPhotoKey(): boolean {
  return noMaptilerKey() && googleKey() === undefined;
}
