declare module '*.jazor' {
  import type { JazorComponent } from 'jazor/runtime';
  const component: JazorComponent<any>;
  export default component;
}
