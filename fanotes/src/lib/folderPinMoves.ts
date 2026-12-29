// Which folder pins a move and a removal change. Without React, so that a check can play every order of the two.
export const inside = (path: string, root: string) => path === root || path.startsWith(root + '/')

/** Pins taken because their file was reported gone, with the time. */
export type DroppedPins = Map<string, number>

/** A move in the app is recorded this long at most after the disk has reported the old place as gone. */
const MOVE_FOLLOWS_MS = 15_000

/** The file or folder `root` is gone: its pins go too, or a new note of the same name would inherit them. */
export const dropPins = (pins: Set<string>, dropped: DroppedPins, root: string, kept: (path: string) => boolean, now: number) => {
  for (const path of [...pins]) if (inside(path, root) && !kept(path)) {
    pins.delete(path)
    dropped.set(path, now)
  }
}

/**
 * The user moved, renamed or (`to` null) trashed `from` in the app. The disk can report the old place as gone before this is
 * recorded: pins taken for that reason just now belong to the move and go to the new place.
 */
export const movePins = (pins: Set<string>, dropped: DroppedPins, from: string, to: string | null, now: number) => {
  for (const [path, at] of [...dropped]) {
    if (now - at > MOVE_FOLLOWS_MS) dropped.delete(path)
    else if (inside(path, from)) {
      dropped.delete(path)
      if (to !== null) pins.add(to + path.slice(from.length))
    }
  }
  for (const path of [...pins]) if (inside(path, from)) {
    pins.delete(path)
    if (to !== null) pins.add(to + path.slice(from.length))
  }
}
