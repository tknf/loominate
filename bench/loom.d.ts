/** wrangler loads `.loom` files as text modules (`rules` in `wrangler.jsonc`). */
declare module "*.loom" {
  const text: string;
  export default text;
}
