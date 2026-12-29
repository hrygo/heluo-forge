// Stylesheets reach the bundle as text: the framework's two sheets and the plugin's own.
declare module '*.css' {
  const css: string;
  export default css;
}
