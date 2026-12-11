/**
 * Reusable ESLint UI Contract guardrails for Freebase apps.
 *
 * Catches common agent failure modes deterministically:
 * - Raw <button>, <input>, <select>, <textarea> outside L5 primitives/
 * - Inline style={{ ... }} overrides outside L5 primitives/
 *
 * Usage in ESLint flat config:
 *   import { createUiContractRules } from "./packages/admin-ui/vendor/freebase-design-system/eslint-ui-contract.mjs";
 *   rules: { ...createUiContractRules("warn") }
 */

export function createUiContractRules(severity = "warn") {
  return {
    "no-restricted-syntax": [
      severity,
      {
        selector: "JSXOpeningElement[name.name='button']",
        message:
          "UI Contract: Use L5 IconButton (preferred) or Button from the design system instead of a raw <button>.",
      },
      {
        selector: "JSXOpeningElement[name.name='input']",
        message:
          "UI Contract: Use L5 Input, Checkbox, Radio, or Toggle from the design system instead of a raw <input>.",
      },
      {
        selector: "JSXOpeningElement[name.name='select']",
        message:
          "UI Contract: Use L5 Select or a Popover menu from the design system instead of a raw <select>.",
      },
      {
        selector: "JSXOpeningElement[name.name='textarea']",
        message:
          "UI Contract: Use L5 Textarea from the design system instead of a raw <textarea>.",
      },
      {
        selector:
          "JSXAttribute[name.name='style'][value.expression.type='ObjectExpression']",
        message:
          "UI Contract: Use CSS Modules + design tokens (var(--...)) instead of inline style={{ ... }}.",
      },
    ],
  };
}
