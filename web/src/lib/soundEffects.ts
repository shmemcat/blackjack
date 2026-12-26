export type TableSoundEffect =
  | "deal"
  | "flip"
  | "shuffle"
  | "chip"
  | "win"
  | "blackjack"
  | "loss"
  | "push"
  | "join"
  | "notification";

const SOUND_FILES: Record<TableSoundEffect, readonly string[]> = {
  deal: [
    "card-slide-1.mp3",
    "card-slide-2.mp3",
    "card-slide-3.mp3",
    "card-slide-4.mp3",
    "card-slide-5.mp3",
    "card-slide-6.mp3",
    "card-slide-7.mp3",
    "card-slide-8.mp3",
  ],
  flip: ["card-place-1.mp3", "card-place-2.mp3"],
  shuffle: ["card-fan-1.mp3", "card-fan-2.mp3"],
  chip: ["pop.mp3"],
  win: ["round-end.mp3"],
  blackjack: ["red-three-celebration.mp3"],
  loss: ["card-place-2.mp3"],
  push: ["card-place-1.mp3"],
  join: ["join-ding.mp3"],
  notification: ["notification.mp3"],
};

const VOLUME_SCALE: Record<TableSoundEffect, number> = {
  deal: 0.72,
  flip: 0.85,
  shuffle: 0.9,
  chip: 0.55,
  win: 0.8,
  blackjack: 0.85,
  loss: 0.5,
  push: 0.48,
  join: 0.75,
  notification: 0.85,
};

export function playTableSound(
  effect: TableSoundEffect,
  volume: number,
  muted: boolean,
): void {
  if (muted || volume <= 0 || typeof Audio === "undefined") return;
  const files = SOUND_FILES[effect];
  const file = files[Math.floor(Math.random() * files.length)];
  const scaled = Math.max(
    0,
    Math.min(1, volume * (VOLUME_SCALE[effect] ?? 1)),
  );
  if (scaled <= 0) return;

  try {
    const audio = new Audio(`${import.meta.env.BASE_URL}sounds/${file}`);
    audio.volume = scaled;
    void audio.play()?.catch(() => {});
  } catch {
    // Ignore autoplay / audio decoding errors
  }
}
