import { css } from "lit";
export const styles = css`
  :host {
    display: block;
    color: var(--primary-text-color, #142f34);
    font: 14px var(--ha-font-family-body, system-ui);
  }
  article {
    background: var(--ha-card-background, var(--card-background-color, white));
    border: 1px solid var(--divider-color, #d4e1e1);
    border-radius: var(--ha-card-border-radius, 14px);
    overflow: hidden;
    container-type: inline-size;
  }
  header,
  nav,
  button,
  .row {
    display: flex;
    align-items: center;
    gap: 9px;
  }
  header {
    padding: 14px 16px;
    flex-wrap: wrap;
  }
  h2 {
    font-size: 19px;
    margin: 0;
    margin-inline-end: auto;
    font-weight: 600;
  }
  button,
  input {
    font: inherit;
    color: inherit;
    background: transparent;
    border: 1px solid var(--divider-color, #d4e1e1);
    border-radius: 9px;
    padding: 8px;
    cursor: pointer;
  }
  button:hover,
  button[aria-pressed="true"] {
    background: var(--secondary-background-color, #edf4f4);
  }
  header button[aria-label] {
    min-width: 36px;
    justify-content: center;
    font-size: 22px;
    line-height: 20px;
  }
  nav button[aria-pressed="true"] {
    color: var(--text-primary-color, white);
    background: var(--primary-color, #194f54);
  }
  nav {
    padding: 0 16px 12px;
    overflow: auto;
  }
  nav button {
    border-radius: 24px;
    padding: 7px 13px;
    white-space: nowrap;
  }
  i {
    width: 10px;
    height: 10px;
    display: inline-block;
    background: var(--dot);
    border-radius: 50%;
    flex: none;
  }
  main {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(275px, 34%);
    height: clamp(410px, 70vh, 960px);
  }
  section {
    overflow: auto;
    padding: 0 12px 12px;
  }
  summary {
    font-weight: 600;
    cursor: pointer;
    padding: 13px 6px;
  }
  .row {
    padding: 12px 6px;
    width: 100%;
    text-align: start;
    border: none;
    border-top: 1px solid var(--divider-color, #d4e1e1);
    border-radius: 0;
  }
  time,
  small {
    font-size: 12px;
    color: var(--secondary-text-color, #516365);
    font-variant-numeric: tabular-nums;
  }
  strong,
  small {
    display: block;
    overflow-wrap: anywhere;
  }
  small {
    margin-top: 4px;
  }
  p {
    margin: 12px;
  }
  @container (max-width:680px) {
    main {
      grid-template-columns: 100%;
      grid-template-rows: 42% 58%;
      height: 73vh;
    }
    header {
      gap: 5px;
    }
    h2 {
      width: 100%;
      margin-bottom: 4px;
    }
  }
`;
