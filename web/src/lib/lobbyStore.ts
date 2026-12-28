const GUEST_NAME_STORAGE = "blackjack.guestName.v1";

export function readStoredGuestName(): string {
  try {
    return localStorage.getItem(GUEST_NAME_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function writeStoredGuestName(name: string): void {
  try {
    localStorage.setItem(GUEST_NAME_STORAGE, name.trim().slice(0, 24));
  } catch {
    // Ignore storage errors
  }
}
