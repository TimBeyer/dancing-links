import { writeFile } from 'node:fs/promises'
import { Session } from 'node:inspector/promises'
import { DancingLinks } from '../index.js'
import { ALL_CONSTRAINTS } from './problems/pentomino/field.js'

const session = new Session()
session.connect()
try {
  await session.post('Profiler.enable')
  await session.post('Profiler.start')

  const dlx = new DancingLinks()
  const solver = dlx.createSolver({ columns: 72 })
  for (const constraint of ALL_CONSTRAINTS) {
    solver.addBinaryConstraint(constraint.data, constraint.row)
  }
  solver.findAll()

  const { profile } = await session.post('Profiler.stop')
  await writeFile('profile.cpuprofile', JSON.stringify(profile))
} finally {
  session.disconnect()
}
