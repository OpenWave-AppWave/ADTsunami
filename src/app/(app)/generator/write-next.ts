"use client";

// The first step asks the second one to write the texts. Kept in memory, not in the address: an address that starts paid
// work would start it again at every reload.
let ad: string | null = null;

export const askForTexts = (id: string) => void (ad = id);
export const textsAsked = (id: string) => ad === id;
export const textsTaken = () => void (ad = null);
