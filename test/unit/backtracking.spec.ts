import { expect } from 'chai'
import { DancingLinks } from '../../index.js'

describe('Backtracking', function () {
  // Duplicating the columns of each primary constraint changes the row
  // widths without changing the set of covers or the order of the choices.
  for (const width of [1, 9]) {
    const expand = (group: number) => Array.from({ length: width }, (_, i) => group * width + i)

    it(`resumes nested choices after forced rows with groups of ${width} columns`, function () {
      const template = new DancingLinks<string>().createSolverTemplate({
        primaryColumns: 5 * width,
        secondaryColumns: 4
      })
      const add = (data: string, group: number, secondary: number[]) => {
        template.addSparseConstraint(data, { primary: expand(group), secondary })
      }

      add('forced', 0, [3])
      add('blocked', 1, [3])
      add('a', 1, [0])
      add('b', 1, [1])
      add('c', 2, [0])
      add('d', 2, [2])
      add('e', 3, [1])
      add('f', 3, [2])
      add('left', 4, [])
      add('right', 4, [])

      const solver = template.createSolver()
      const expected = [
        ['forced', 'a', 'd', 'e', 'left'],
        ['forced', 'a', 'd', 'e', 'right'],
        ['forced', 'b', 'f', 'c', 'left'],
        ['forced', 'b', 'f', 'c', 'right']
      ]
      const stream = solver.createGenerator()
      expect(stream.next().value).to.deep.equal(solver.findOne()[0])
      expect(solver.find(3).map(solution => solution.map(entry => entry.data))).to.deep.equal(
        expected.slice(0, 3)
      )
      expect([...stream].map(solution => solution.map(entry => entry.data))).to.deep.equal(
        expected.slice(1)
      )
      expect(
        template
          .createSolver()
          .findAll()
          .map(solution => solution.map(entry => entry.data))
      ).to.deep.equal(expected)
    })

    it(`recovers from a dead end in an unsorted row with groups of ${width} columns`, function () {
      const solver = new DancingLinks<string>().createSolver({ columns: 4 * width })
      // Every way of covering group 3 conflicts with the first choice for 0.
      // Undoing that choice must restore links on both sides of the pivot.
      solver.addSparseConstraint('dead end', [1, 0, 2].flatMap(expand))
      solver.addSparseConstraint('viable', [2, 0].flatMap(expand))
      solver.addSparseConstraint('left', [1, 3].flatMap(expand))
      solver.addSparseConstraint('right', [3, 2].flatMap(expand))
      solver.addSparseConstraint('other', [3, 1].flatMap(expand))

      const expected = [
        ['viable', 'left'],
        ['viable', 'other']
      ]
      expect(solver.findAll().map(s => s.map(row => row.data))).to.deep.equal(expected)
      expect([...solver.createGenerator()].map(s => s.map(row => row.data))).to.deep.equal(expected)
    })
  }

  it('resumes a search after a choice removes more than 65,535 nodes', function () {
    const solver = new DancingLinks<string>().createSolver({
      primaryColumns: 2,
      secondaryColumns: 3
    })
    solver.addSparseConstraint('a', { primary: [0], secondary: [0] })
    solver.addSparseConstraint('b', { primary: [0], secondary: [1] })
    solver.addSparseConstraint('c', { primary: [1], secondary: [0] })
    solver.addSparseConstraint('d', { primary: [1], secondary: [1] })

    // Both choices for column 0 eliminate these optional rows, unlinking
    // two nodes per row before the next level of the search.
    const extra = { data: 'unused', columnIndices: { primary: [], secondary: [0, 1, 2] } }
    solver.addSparseConstraints(Array(32_769).fill(extra))
    const expected = [
      ['a', 'd'],
      ['b', 'c']
    ]
    expect([...solver.createGenerator()].map(s => s.map(row => row.data))).to.deep.equal(expected)
    expect(solver.findAll().map(s => s.map(row => row.data))).to.deep.equal(expected)
  })

  it('finishes once when all choices are forced and reports a late contradiction', function () {
    const solver = new DancingLinks<number>().createSolver({ columns: 4 })
    solver.addSparseConstraint(1, [0, 1])
    solver.addSparseConstraint(2, [1, 2])
    solver.addSparseConstraint(3, [2, 3])
    const solutions = [...solver.createGenerator()]
    expect(solutions).to.have.length(1)
    expect(solutions[0].map(row => row.data)).to.have.members([1, 3])

    const impossible = new DancingLinks<number>().createSolver({ columns: 3 })
    impossible.addSparseConstraint(1, [0, 1])
    impossible.addSparseConstraint(2, [1, 2])
    expect(impossible.findAll()).to.deep.equal([])
    expect([...impossible.createGenerator()]).to.deep.equal([])
  })
})
