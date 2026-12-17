// Only the YouTube channel/catalog add-on is excluded. Trailer URLs and
// player transports, including YouTube playback, are deliberately untouched.
export const YOUTUBE_CHANNELS_ID = 'com.linvo.stremiochannels';

export function applySharedAddonPolicy(addons) {
  return addons.filter((addon) => addon?.manifest?.id !== YOUTUBE_CHANNELS_ID);
}
