import type { BuildOptions } from '../../../helpers/compile/build'
import { build } from '../../../helpers/compile/build'

const defaultBuildConfig: BuildOptions = {
  name: 'default',
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index',
  bundle: true,
}

void build([defaultBuildConfig])
