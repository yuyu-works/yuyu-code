import { create } from 'zustand'

/** Turns the menu took today while the pet changes daily. Not kept: tomorrow goes on as ever. */
export const useSkipped = create<{ day: number; turns: number }>(() => ({ day: 0, turns: 0 }))
