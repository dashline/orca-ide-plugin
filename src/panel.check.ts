// `orca plugin check` renders the panel once per scenario with the real worker, which reads the live catalog.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  live: {}
})
