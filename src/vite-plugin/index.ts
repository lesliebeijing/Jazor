import fs from 'node:fs';
import type { Plugin } from 'vite';
import { compileJazor, type CompileOptions } from '../compiler/index.ts';

export interface JazorPluginOptions {
  runtimeImport?: string;
}

export function jazor(options: JazorPluginOptions = {}): Plugin {
  return {
    name: 'vite-plugin-jazor',
    enforce: 'pre',

    transform(code, id) {
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.jazor')) return null;

      let fullSource = code;

      // Blazor-style CSS Isolation: auto-load sibling `Component.jazor.css` as scoped style
      const sidecarCss = `${cleanId}.css`;
      if (fs.existsSync(sidecarCss)) {
        this.addWatchFile(sidecarCss);
        const cssContent = fs.readFileSync(sidecarCss, 'utf-8');
        fullSource += `\n<style scoped>\n${cssContent}\n</style>\n`;
      }

      const compileOpts: CompileOptions = {
        filename: cleanId,
        runtimeImport: options.runtimeImport ?? 'jazor/runtime',
      };

      const result = compileJazor(fullSource, compileOpts);
      return {
        code: result.code,
        map: null,
      };
    },
  };
}

export default jazor;
