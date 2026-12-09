import { parseJazor, JazorParseError } from './parser.ts';
import { generateCode, type CompileOptions, type CompileResult } from './codegen.ts';

export { parseJazor, JazorParseError } from './parser.ts';
export {
  generateCode,
  JazorCompileError,
  type CompileOptions,
  type CompileResult,
} from './codegen.ts';
export { scopeCss, createScopeId } from './css.ts';
export type * from './ast.ts';

export function compileJazor(source: string, options: CompileOptions = {}): CompileResult {
  const doc = parseJazor(source, options.filename);
  return generateCode(doc, options);
}
