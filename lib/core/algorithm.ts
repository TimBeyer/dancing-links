/**
 * Knuth's Dancing Links Implementation
 *
 * Implements Knuth's Algorithm X using Dancing Links technique for solving
 * exact cover problems. Uses Struct-of-Arrays architecture with typed arrays.
 *
 * Reference: https://arxiv.org/pdf/cs/0011047.pdf
 * Based on: https://github.com/shreevatsa/knuth-literate-programs/blob/master/programs/dance.pdf
 *
 * ARCHITECTURE:
 * - Struct-of-Arrays data layout using adaptive 16/32-bit navigation fields
 * - Index-based references with a width-appropriate reserved sentinel
 * - Pre-allocated storage based on constraint matrix analysis
 * - Iterative search with a resumable stack of choices
 *
 * ALGORITHM OPTIMIZATIONS:
 * - Early termination for impossible constraints (columns with 0 options)
 * - Unit propagation for forced moves (columns with 1 option)
 * - Delay backtracking until the first branch and log removals for short rows
 * - Pre-calculated pointers to reduce data dependencies
 * - Local typed-array aliases to avoid repeated object-property loads in hot loops
 */

import type { ConstraintRow, Result } from '../types/interfaces.js'
import type { ColumnStore, NodeStore } from './data-structures.js'
import type { SearchContext } from './problem-builder.js'

type UndoStack = NodeStore['up']

// Logging costs a write and a read per unlinked node. Ordinary DLX instead
// rediscovers one row at a time, and amortizes the lookup over all its nodes.
// Random matrices with varying row widths showed a crossover near eight
// entries per row. Use the mean so dispatch needs no extra input traversal.
const WIDE_ROW_LENGTH = 8

/**
 * A node can be unlinked only once along the active path. Its up/down slots
 * retain the neighbors it had at removal. Replaying removals in reverse makes
 * those neighbors valid again without finding each affected row a second time.
 */
function restoreNodes(
  nodes: NodeStore,
  columns: ColumnStore,
  undo: UndoStack,
  top: number
): number {
  const { up, down, col } = nodes
  const { len } = columns
  for (let nn = undo[--top]; nn !== 0; nn = undo[--top]) {
    const uu = up[nn]
    const dd = down[nn]
    down[uu] = nn
    up[dd] = nn
    len[col[nn]]++
  }
  return top
}

/**
 * Hide a column and every row that intersects it.
 *
 * Keep this hot operation at module scope so repeated searches share one
 * function identity. Creating it inside search causes optimized callers to
 * deoptimize when the next search installs a different closure at the same
 * call site.
 */
function cover(nodes: NodeStore, columns: ColumnStore, colIndex: number): void {
  const { down, up, col, rowIndex, rowStart } = nodes
  const { len, prev, next } = columns
  const leftColIndex = prev[colIndex]
  const rightColIndex = next[colIndex]
  next[leftColIndex] = rightColIndex
  prev[rightColIndex] = leftColIndex
  const colHeadIndex = colIndex
  for (let rr = down[colHeadIndex]; rr !== colHeadIndex; ) {
    const nextRR = down[rr]
    const row = rowIndex[rr]
    const firstInRow = rowStart[row]
    const afterRow = rowStart[row + 1]
    // This pair is the circular right traversal expressed as two contiguous
    // ranges. It preserves DLX ordering while removing a dependent pointer load
    // from every visited node and exposing linear access to the CPU prefetcher.
    for (let nn = rr + 1; nn < afterRow; nn++) {
      const uu = up[nn]
      const dd = down[nn]
      down[uu] = dd
      up[dd] = uu
      len[col[nn]]--
    }
    for (let nn = firstInRow; nn < rr; nn++) {
      const uu = up[nn]
      const dd = down[nn]
      down[uu] = dd
      up[dd] = uu
      len[col[nn]]--
    }
    rr = nextRR
  }
}

/** Restore a previously covered column. */
function uncover(nodes: NodeStore, columns: ColumnStore, colIndex: number): void {
  const { down, up, col, rowIndex, rowStart } = nodes
  const { len, prev, next } = columns
  const colHeadIndex = colIndex
  for (let rr = up[colHeadIndex]; rr !== colHeadIndex; ) {
    const nextRR = up[rr]
    const row = rowIndex[rr]
    const firstInRow = rowStart[row]
    const afterRow = rowStart[row + 1]
    // Reverse the exact contiguous ranges used by cover so vertical links are
    // restored in DLX order without a per-node left-pointer dependency.
    for (let nn = rr - 1; nn >= firstInRow; nn--) {
      const uu = up[nn]
      const dd = down[nn]
      down[uu] = nn
      up[dd] = nn
      len[col[nn]]++
    }
    for (let nn = afterRow - 1; nn > rr; nn--) {
      const uu = up[nn]
      const dd = down[nn]
      down[uu] = nn
      up[dd] = nn
      len[col[nn]]++
    }
    rr = nextRR
  }
  const leftColIndex = prev[colIndex]
  const rightColIndex = next[colIndex]
  next[leftColIndex] = colIndex
  prev[rightColIndex] = colIndex
}

/**
 * Cover a column while recording the removed nodes in order. Keep the two
 * cover loops separate so the choice of restoration strategy happens once
 * per column, outside the per-node operations.
 */
function coverLogged(
  nodes: NodeStore,
  columns: ColumnStore,
  colIndex: number,
  undo: UndoStack,
  top: number
): number {
  const { down, up, col, rowIndex, rowStart } = nodes
  const { len, prev, next } = columns
  const leftColIndex = prev[colIndex]
  const rightColIndex = next[colIndex]
  next[leftColIndex] = rightColIndex
  prev[rightColIndex] = leftColIndex
  const colHeadIndex = colIndex
  for (let rr = down[colHeadIndex]; rr !== colHeadIndex; ) {
    const nextRR = down[rr]
    const row = rowIndex[rr]
    const firstInRow = rowStart[row]
    const afterRow = rowStart[row + 1]
    // The log preserves removal order. Walk one contiguous range, shifting
    // positions at or beyond the pivot by one to skip it without splitting
    // each short row into two variable-length loops.
    for (let i = firstInRow; i < afterRow - 1; i++) {
      const nn = i + Number(i >= rr)
      const uu = up[nn]
      const dd = down[nn]
      down[uu] = dd
      up[dd] = uu
      len[col[nn]]--
      undo[top++] = nn
    }
    rr = nextRR
  }
  return top
}

/** Vertical links are already restored. Relink the header in the primary list. */
function relink(columns: ColumnStore, colIndex: number): void {
  const { prev, next } = columns
  const leftColIndex = prev[colIndex]
  const rightColIndex = next[colIndex]
  next[leftColIndex] = colIndex
  prev[rightColIndex] = colIndex
}

/**
 * Cover every other column in a chosen row as one hot operation.
 *
 * A typical exact-cover row touches several columns. Batching them here loads
 * the typed-array views once and crosses the JS function boundary once per row,
 * rather than once per column, while preserving the circular rightward order.
 */
function coverRow(nodes: NodeStore, columns: ColumnStore, currentNodeIndex: number): void {
  const { down, up, col, rowIndex, rowStart } = nodes
  const { len, prev, next } = columns
  const chosenRow = rowIndex[currentNodeIndex]
  const firstChosenNode = rowStart[chosenRow]
  const afterChosenRow = rowStart[chosenRow + 1]
  let pp = currentNodeIndex + 1
  let afterRange = afterChosenRow
  while (true) {
    for (; pp < afterRange; pp++) {
      const colIndex = col[pp]
      const leftColIndex = prev[colIndex]
      const rightColIndex = next[colIndex]
      next[leftColIndex] = rightColIndex
      prev[rightColIndex] = leftColIndex
      for (let rr = down[colIndex]; rr !== colIndex; ) {
        const nextRR = down[rr]
        const row = rowIndex[rr]
        const firstInRow = rowStart[row]
        const afterRow = rowStart[row + 1]
        for (let nn = rr + 1; nn < afterRow; nn++) {
          const uu = up[nn]
          const dd = down[nn]
          down[uu] = dd
          up[dd] = uu
          len[col[nn]]--
        }
        for (let nn = firstInRow; nn < rr; nn++) {
          const uu = up[nn]
          const dd = down[nn]
          down[uu] = dd
          up[dd] = uu
          len[col[nn]]--
        }
        rr = nextRR
      }
    }
    if (afterRange === currentNodeIndex) {
      return
    }
    pp = firstChosenNode
    afterRange = currentNodeIndex
  }
}

/** Restore a chosen row's other columns in the exact reverse order of coverRow. */
function uncoverRow(nodes: NodeStore, columns: ColumnStore, currentNodeIndex: number): void {
  const { down, up, col, rowIndex, rowStart } = nodes
  const { len, prev, next } = columns
  const chosenRow = rowIndex[currentNodeIndex]
  const firstChosenNode = rowStart[chosenRow]
  const afterChosenRow = rowStart[chosenRow + 1]
  let pp = currentNodeIndex - 1
  let beforeRange = firstChosenNode - 1
  while (true) {
    for (; pp > beforeRange; pp--) {
      const colIndex = col[pp]
      for (let rr = up[colIndex]; rr !== colIndex; ) {
        const nextRR = up[rr]
        const row = rowIndex[rr]
        const firstInRow = rowStart[row]
        const afterRow = rowStart[row + 1]
        for (let nn = rr - 1; nn >= firstInRow; nn--) {
          const uu = up[nn]
          const dd = down[nn]
          down[uu] = nn
          up[dd] = nn
          len[col[nn]]++
        }
        for (let nn = afterRow - 1; nn > rr; nn--) {
          const uu = up[nn]
          const dd = down[nn]
          down[uu] = nn
          up[dd] = nn
          len[col[nn]]++
        }
        rr = nextRR
      }
      const leftColIndex = prev[colIndex]
      const rightColIndex = next[colIndex]
      next[leftColIndex] = colIndex
      prev[rightColIndex] = colIndex
    }
    if (beforeRange === currentNodeIndex) {
      return
    }
    pp = afterChosenRow - 1
    beforeRange = currentNodeIndex
  }
}

/** Select the shortest active primary column. */
function pickBestColumn(columns: ColumnStore): number {
  const rootColIndex = 0
  const { len, next } = columns
  const rootNext = next[rootColIndex]
  let lowestLen = len[rootNext]
  let lowest = rootNext

  // Zero is the absolute lower bound, so an impossible first column makes the
  // rest of the minimum-selection scan redundant.
  if (lowestLen === 0) {
    return lowest
  }

  for (
    let curColIndex = next[rootNext];
    curColIndex !== rootColIndex;
    curColIndex = next[curColIndex]
  ) {
    const length = len[curColIndex]

    // A unit column is forced. Prioritizing it propagates that constraint
    // immediately and avoids exploring a wider branching column first.
    if (length === 1) {
      return curColIndex
    }

    if (length < lowestLen) {
      lowestLen = length
      lowest = curColIndex

      // No later column can improve on zero.
      if (lowestLen === 0) {
        break
      }
    }
  }

  return lowest
}

/**
 * Materialize one solution outside the search loop's optimization unit.
 *
 * Object creation is rare relative to link updates. Isolating it here keeps
 * allocation feedback out of the search loop, while the exact-size result
 * array avoids dynamic growth for each solution that is returned.
 */
function materializeSolution<T>(
  nodes: NodeStore,
  rows: ConstraintRow<T>[],
  choice: number[],
  deepestLevel: number
): Result<T>[] {
  const results = new Array<Result<T>>(deepestLevel + 1)
  for (let level = 0; level <= deepestLevel; level++) {
    const nodeIndex = choice[level]!
    results[level] = {
      index: nodes.rowIndex[nodeIndex],
      data: rows[nodes.rowIndex[nodeIndex]].data
    }
  }
  return results
}

/**
 * Before the first branch every choice is mandatory. A fresh search owns its
 * links, so it never needs to undo this prefix. Keeping the loop separate also
 * lets V8 inline the ordinary cover operations independently of backtracking.
 */
export function search<T>(context: SearchContext<T>, numSolutions: number): Result<T>[][] {
  if (context.hasStarted) {
    return context.level < 0 ? [] : explore(context, numSolutions, 0)
  }

  context.hasStarted = true
  const { nodes, columns, choice } = context
  const { next, len } = columns
  let level = 0
  while (next[0] !== 0) {
    const pivot = pickBestColumn(columns)
    const length = len[pivot]
    if (length === 0) {
      context.level = -1
      return []
    }
    if (length > 1) {
      context.firstBranch = level
      context.level = level

      // Zero is the root header, so it can delimit removals in the log.
      // Each depth uses one marker for the pivot and one for the chosen row.
      // A path visits each data node at most once and consumes at least
      // one distinct row and one distinct primary column per depth.
      const dataNodes = nodes.size - columns.size
      if (dataNodes < WIDE_ROW_LENGTH * context.rows.length) {
        const capacity = dataNodes + 2 * Math.min(context.rows.length, columns.size - 1)
        context.undo =
          nodes.up instanceof Uint16Array ? new Uint16Array(capacity) : new Int32Array(capacity)
      }
      return explore(context, numSolutions, pivot)
    }

    const node = nodes.down[pivot]
    choice[level++] = node
    cover(nodes, columns, pivot)
    coverRow(nodes, columns, node)
  }
  context.level = -1
  return [materializeSolution(nodes, context.rows, choice, level - 1)]
}

/**
 * A nonzero pivot starts a level with at least one candidate. Zero means
 * backtrack, including when resuming just after yielding a solution. The
 * chosen node identifies both the row to undo and its still-covered pivot.
 */
function explore<T>(context: SearchContext<T>, numSolutions: number, pivot: number): Result<T>[][] {
  const { nodes, columns, choice, firstBranch, undo } = context
  const { down, col } = nodes
  const { next, len } = columns
  const solutions: Result<T>[][] = []
  let level = context.level
  let top = context.undoTop
  while (true) {
    let currentNodeIndex: number
    if (pivot !== 0) {
      if (undo) {
        undo[top++] = 0
        top = coverLogged(nodes, columns, pivot, undo, top)
      } else {
        cover(nodes, columns, pivot)
      }
      currentNodeIndex = down[pivot]
    } else {
      currentNodeIndex = choice[level]!
      const previousPivot = col[currentNodeIndex]
      if (undo) {
        const row = nodes.rowIndex[currentNodeIndex]
        const start = nodes.rowStart[row]
        const end = nodes.rowStart[row + 1]
        top = restoreNodes(nodes, columns, undo, top)
        for (let i = end - 2; i >= start; i--) {
          const other = i + Number(i >= currentNodeIndex)
          relink(columns, col[other])
        }
      } else {
        uncoverRow(nodes, columns, currentNodeIndex)
      }

      // Try the next candidate, or unwind the pivot if none remain.
      currentNodeIndex = down[currentNodeIndex]
      if (currentNodeIndex === previousPivot) {
        if (level === firstBranch) {
          context.level = -1
          return solutions
        }
        if (undo) {
          top = restoreNodes(nodes, columns, undo, top)
          relink(columns, previousPivot)
        } else {
          uncover(nodes, columns, previousPivot)
        }
        level--
        continue
      }
    }

    choice[level] = currentNodeIndex

    // The pivot stays covered between sibling choices. The remaining
    // columns can be covered in storage order as long as backtracking undoes
    // them in reverse. This leaves the order of candidate rows intact.
    if (undo) {
      const row = nodes.rowIndex[currentNodeIndex]
      const start = nodes.rowStart[row]
      const end = nodes.rowStart[row + 1]
      undo[top++] = 0
      for (let i = start; i < end - 1; i++) {
        const other = i + Number(i >= currentNodeIndex)
        top = coverLogged(nodes, columns, col[other], undo, top)
      }
    } else {
      coverRow(nodes, columns, currentNodeIndex)
    }

    if (next[0] === 0) {
      solutions.push(materializeSolution(nodes, context.rows, choice, level))
      if (solutions.length === numSolutions) {
        context.level = level
        context.undoTop = top
        return solutions
      }
    } else {
      const best = pickBestColumn(columns)
      if (len[best] !== 0) {
        level++
        pivot = best
        continue
      }
    }
    // A solution or an empty column ends this branch.
    pivot = 0
  }
}
