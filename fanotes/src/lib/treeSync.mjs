// Applies vault-tree results in the order the requests were issued.
//
// Several things ask the main process for the tree at the same time: our own
// refresh after a create/rename/move, the file watcher, the cached and fast tree
// at startup, the idle full scan. Their answers can arrive in any order. Without
// a guard a slow request that started BEFORE a new folder was created can
// resolve after the refresh that already shows it and put the old tree back.
//
// A result is applied only if no request issued later has already been applied.

//
// A local edit (patch) is remembered with the newest ticket at that moment. A tree
// requested before the edit but applied after it is run through `reapply(tree, touch)`
// for every such edit, so a scan that read the file before the save cannot bring
// the old time back.

export function createTreeSync(apply, reapply) {
  let issued = 0
  let applied = 0
  let touches = []
  return {
    /** Take a ticket right before asking for a tree. */
    begin() {
      issued += 1
      return issued
    },
    /** True when this ticket's tree is still the newest one and was applied. */
    accept(ticket, tree) {
      if (ticket <= applied) return false
      applied = ticket
      if (reapply) {
        for (const entry of touches) if (ticket <= entry.mark) tree = reapply(tree, entry.touch)
        touches = touches.filter((entry) => entry.mark >= ticket)
      }
      apply(tree)
      return true
    },
    /** Apply a local edit of the current tree (a saved note's new time). Tickets are untouched, so a scan in flight still lands; `touch` is replayed on it. */
    patch(tree, touch) {
      if (reapply && touch !== undefined) touches.push({ touch, mark: issued })
      apply(tree)
    },
    /** Ask for a tree via load(); apply it unless a later request already won. */
    async request(load) {
      const ticket = this.begin()
      const tree = await load()
      return { tree, applied: this.accept(ticket, tree) }
    },
  }
}
