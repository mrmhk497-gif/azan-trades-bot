// Model JSON is large and its shape is checked at runtime by ml/inference.js;
// typing every tree literal would only slow tsc down.
declare module "*.json" {
  const value: {
    meta: Record<string, unknown>;
    features: string[];
    trees: unknown[];
  };
  export default value;
}
