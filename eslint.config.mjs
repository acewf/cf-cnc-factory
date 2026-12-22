import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", ".wrangler/**", "env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx", "scripts/**/*.mjs"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["**/*.tsx"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Tailwind-first: a style object whose values are all static literals
      // could have been className. Runtime values (identifiers, calls,
      // templates, spreads) are left alone, so a report is always a real
      // violation. `:has()` must use descendant selectors: esquery does not
      // support a leading child combinator inside it.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "JSXAttribute[name.name='style'] > JSXExpressionContainer > ObjectExpression" +
            ":has(Property)" +
            ":not(:has(SpreadElement))" +
            ":not(:has(Property > *.value:not(Literal)))",
          message:
            "Avoid style={{}} for static values: use Tailwind classes. Inline style is only for runtime or computed values.",
        },
      ],
    },
  },
);
