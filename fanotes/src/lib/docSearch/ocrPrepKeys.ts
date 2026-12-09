/** Waiter keys ('id' or 'id:rotation') that an error reply carrying only the request id has to reject. */
export const pendingKeysForError = (keys: string[], id: number) => keys.filter((key) => key === `${id}` || key.startsWith(`${id}:`))
