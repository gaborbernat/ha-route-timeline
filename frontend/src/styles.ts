import { css } from "lit";
export const styles = css`
  :host {
    display: block;
    color: var(--primary-text-color, #192f40);
    font: 14px/1.45 var(--ha-font-family-body, system-ui);
    --paper: var(--card-background-color, #fff);
    --subtle: var(--secondary-text-color, #586e7c);
    --border: var(--divider-color, #e3e9ed);
    --accent: var(--primary-color, #007f83);
    --track: var(--accent);
    --tint: color-mix(in srgb, var(--accent) 9%, var(--paper));
  }
  :host([panel]) {
    height: 100%;
  }
  /* The map comes last in the document so keyboard focus reaches the timeline first, and order puts it back on top. */
  article {
    display: flex;
    flex-direction: column;
    position: relative;
    isolation: isolate;
    container-type: inline-size;
    --panel-width: min(var(--width, clamp(380px, 32cqi, 420px)), 46%);
    overflow: hidden;
    background: var(--paper);
    border-radius: var(--ha-card-border-radius, 16px);
  }
  :host([panel]) article {
    height: 100%;
    border-radius: 0;
  }
  aside {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--paper);
  }
  route-timeline-map {
    order: -1;
    height: var(--height, clamp(240px, 68cqi, 400px));
  }
  :host([panel]) route-timeline-map {
    flex: 1;
    min-height: 170px;
  }
  /* The scale ruler sits above the attribution and needs room below the zoom and fit buttons. */
  :host([panel]) route-timeline-map[scale] {
    min-height: 190px;
  }
  /* A landscape phone cannot fit the map controls, header and chips when they stack, so the panel scrolls instead.
     Side by side layouts place the timeline over the map and never overflow. */
  @media (max-height: 420px) {
    :host([panel]) article:not([map-hidden]) {
      overflow-y: auto;
    }
    :host([panel]) article:not([map-hidden]) aside {
      flex-shrink: 0;
    }
  }
  section {
    overflow: auto;
    max-height: 430px;
    scrollbar-width: thin;
  }
  /* A row scrolled into view lands below the sticky day header instead of under it. */
  section:has(summary) {
    scroll-padding-top: 40px;
  }
  :host([panel]) section {
    overscroll-behavior: contain;
  }
  :host([panel]) article.vertical section {
    max-height: 48dvh;
  }
  header,
  nav,
  button,
  h2,
  .tools,
  .calendar,
  label,
  summary,
  i {
    display: flex;
    align-items: center;
  }
  header,
  nav {
    flex: none;
  }
  header {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 9px 0;
    padding: 12px 16px 0;
  }
  h2 {
    gap: 9px;
    font-weight: 650;
    font-size: 19px;
    line-height: 1.25;
    margin: 0;
    overflow-wrap: anywhere;
  }
  h2 svg {
    color: var(--accent);
    width: 25px;
    height: 25px;
  }
  svg {
    width: 20px;
    height: 20px;
    fill: currentColor;
    flex: none;
  }
  button,
  input {
    font: inherit;
    color: inherit;
    cursor: pointer;
    background: transparent;
    border: none;
    padding: 0;
  }
  button {
    justify-content: center;
    gap: 7px;
    border-radius: 10px;
    min-height: 36px;
    min-width: 36px;
  }
  @media (hover: hover) {
    button:hover,
    summary:hover {
      background: color-mix(in srgb, currentColor 6%, transparent);
    }
  }
  button:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .tools {
    grid-column: 2;
    grid-row: 1;
    gap: 4px;
    color: var(--subtle);
  }
  .tools > button[aria-expanded="false"],
  .options > button[aria-expanded="true"] {
    background: var(--tint);
    color: var(--accent);
  }
  .options {
    position: relative;
  }
  #options {
    position: absolute;
    z-index: 3;
    top: calc(100% + 4px);
    inset-inline-end: 0;
    display: grid;
    min-width: 200px;
    padding: 6px;
    background: var(--paper);
    color: var(--primary-text-color, #192f40);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 6px 24px #0003;
  }
  #options > div {
    display: grid;
  }
  #options > div + div {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }
  #options h4 {
    margin: 6px 10px 4px;
    color: var(--subtle);
    font-size: 12px;
    font-weight: 600;
  }
  #options button {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
    min-height: 40px;
    padding: 0 10px;
    border-radius: 8px;
    color: inherit;
    text-decoration: none;
    white-space: nowrap;
  }
  #options svg {
    color: var(--accent);
  }
  #options [aria-pressed="false"] svg {
    visibility: hidden;
  }
  @media (pointer: coarse) {
    #options button {
      min-height: 44px;
    }
  }
  dialog {
    width: min(360px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    padding: 16px;
    background: var(--paper);
    color: var(--primary-text-color, #192f40);
    border: 1px solid var(--border);
    border-radius: 16px;
    box-shadow: 0 12px 40px #0004;
  }
  dialog::backdrop {
    background: #0006;
  }
  #settings {
    margin: 0 0 12px;
    padding: 0;
    color: inherit;
    font-size: 18px;
    border: 0;
  }
  dialog fieldset {
    display: grid;
    margin: 0 0 12px;
    padding: 0;
    border: 0;
  }
  dialog legend {
    margin-bottom: 4px;
    color: var(--subtle);
    font-size: 12px;
    font-weight: 600;
  }
  dialog label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
  }
  dialog input {
    width: 18px;
    height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }
  dialog footer {
    position: sticky;
    bottom: -16px;
    margin: 0 -16px -16px;
    padding: 8px 16px 16px;
    background: var(--paper);
    border-top: 1px solid var(--border);
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  dialog footer button {
    min-height: 40px;
    padding: 0 14px;
    border-radius: 8px;
    color: var(--accent);
  }
  dialog footer button:last-child {
    background: var(--accent);
    color: var(--paper);
  }
  @media (pointer: coarse) {
    dialog label,
    dialog footer button {
      min-height: 44px;
    }
  }
  .calendar {
    position: relative;
    container-type: inline-size;
    grid-column: 1/-1;
    justify-content: space-between;
    border-radius: 10px;
    background: color-mix(in srgb, var(--subtle) 8%, var(--paper));
  }
  .calendar button:disabled {
    cursor: default;
    opacity: 0.35;
    background: transparent;
  }
  .calendar button:dir(rtl) {
    transform: scaleX(-1);
  }
  nav {
    gap: 8px;
    overflow-x: auto;
    padding: 12px 16px;
    scrollbar-width: thin;
  }
  nav button {
    font-size: 13px;
    font-weight: 560;
    border: 1px solid var(--border);
    border-radius: 24px;
    white-space: nowrap;
    padding: 4px 12px 4px 6px;
    min-height: 34px;
    flex: none;
  }
  nav button:first-child {
    padding-inline-start: 12px;
  }
  nav button[aria-pressed="true"] {
    background: color-mix(in srgb, var(--track) 10%, var(--paper));
    color: var(--track);
    border-color: var(--track);
  }
  i {
    font-style: normal;
    justify-content: center;
    border-radius: 50%;
    color: white;
    background: var(--track);
    overflow: hidden;
  }
  nav i,
  img {
    width: 23px;
    height: 23px;
    font-size: 12px;
    object-fit: cover;
  }
  summary {
    gap: 8px;
    cursor: pointer;
    padding: 9px 16px;
    border-block: 1px solid var(--border);
    color: var(--subtle);
    font-weight: 600;
    font-size: 13px;
    background: color-mix(in srgb, var(--subtle) 5%, var(--paper));
  }
  /* Each day's header stays in view while its rows scroll by. */
  summary {
    position: sticky;
    top: 0;
    z-index: 2;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary {
    flex-wrap: wrap;
  }
  .distances,
  summary .count {
    margin-inline-start: auto;
  }
  summary .count {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  summary .count + .distances {
    margin-inline-start: 0;
  }
  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .stale {
    display: flex;
    align-items: center;
    flex-basis: 100%;
    gap: 6px;
    color: var(--subtle);
    font-size: 12px;
    font-weight: 400;
  }
  .stale svg {
    width: 14px;
    height: 14px;
  }
  .stale a {
    color: inherit;
  }
  .figures {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin: 0;
    padding: 6px 16px;
    border-block-end: 1px solid var(--border);
    color: var(--subtle);
    font-weight: 600;
    font-size: 13px;
  }
  summary svg {
    flex: none;
    width: 17px;
  }
  details[open] summary > svg {
    transform: rotate(180deg);
  }
  h3 small {
    float: inline-end;
    color: var(--subtle);
    font-weight: 600;
    font-size: 13px;
  }
  .summary > button {
    width: 100%;
    justify-content: flex-start;
    gap: 8px;
    padding: 9px 16px;
    border-radius: 0;
    border-block-end: 1px solid var(--border);
    color: var(--subtle);
    font-weight: 600;
    font-size: 13px;
  }
  .summary > button svg {
    width: 17px;
  }
  .summary > button > span:first-of-type {
    flex: 1;
    text-align: start;
  }
  .totals {
    display: grid;
    gap: 10px;
    padding: 12px 16px 14px;
    border-block-end: 1px solid var(--border);
    font-size: 13px;
  }
  .totals h4 {
    margin: 0;
    color: var(--track);
    font-size: 14px;
  }
  .totals dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 8px;
    margin: 0;
  }
  .totals dt {
    color: var(--subtle);
    font-size: 12px;
  }
  .totals dd {
    margin: 2px 0 0;
    font-weight: 650;
    font-size: 15px;
  }
  .bar {
    display: flex;
    gap: 2px;
    height: 8px;
    margin: 0;
    border-radius: 4px;
    overflow: hidden;
  }
  .bar span,
  .activities svg {
    background: var(--share);
  }
  .activities,
  .places {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .activities li {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .activities svg {
    width: 18px;
    height: 18px;
    padding: 3px;
    border-radius: 50%;
    color: white;
  }
  .activities span:last-child {
    margin-inline-start: auto;
    color: var(--subtle);
  }
  .places button {
    display: grid;
    justify-content: start;
    gap: 0;
    width: calc(100% + 16px);
    margin-inline-start: -8px;
    padding: 4px 8px;
    border-radius: 8px;
    text-align: start;
  }
  .places small {
    color: var(--subtle);
    font-weight: 400;
  }
  .distances {
    display: flex;
    gap: 10px;
  }
  .distances > span {
    white-space: nowrap;
  }
  /* Narrow cards have room for one figure: the farthest any shown tracker went, as the calendar marks it. */
  .distances .largest {
    display: none;
  }
  @container (max-width:480px) {
    .distances .tracker {
      display: none;
    }
    .distances .largest {
      display: inline;
    }
  }
  .distances .tracker::before {
    content: "";
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-inline-end: 4px;
    border-radius: 50%;
    background: var(--track);
  }
  .more {
    justify-self: start;
    padding-inline: 8px;
    margin-inline-start: -8px;
    color: var(--accent);
    font-weight: 600;
  }
  [dark] :is(h3, .totals h4, nav button[aria-pressed="true"], .row i.trip) {
    color: color-mix(in srgb, var(--track) 52%, white);
  }
  h3 {
    color: var(--track);
    overflow-wrap: anywhere;
    margin: 0;
    padding: 10px 16px;
    font-size: 14px;
    border-block-end: 1px solid var(--border);
  }
  [ampm] {
    --time: 70px;
  }
  .row {
    display: grid;
    grid-template-columns: var(--time, 45px) 34px minmax(0, 1fr) auto;
    gap: 12px;
    position: relative;
    width: 100%;
    padding: 11px 17px;
    border-radius: 0;
    text-align: start;
    min-height: 65px;
    font-variant-numeric: tabular-nums;
  }
  .row[aria-pressed="true"] {
    background: color-mix(in srgb, var(--track) 10%, var(--paper));
    box-shadow: inset 3px 0 var(--track);
  }
  .row time,
  .stats {
    font-weight: 550;
    font-size: 13px;
  }
  .row small {
    display: block;
    color: var(--subtle);
    font-size: 12px;
    margin-top: 2px;
    font-weight: 450;
  }
  strong {
    font-size: 15px;
    font-weight: 640;
    overflow-wrap: anywhere;
  }
  .stats {
    text-align: end;
  }
  .row i {
    width: 32px;
    height: 32px;
    box-shadow: 0 0 0 3px var(--paper);
    z-index: 1;
    --mdc-icon-size: 20px;
  }
  .row i.trip {
    color: var(--track);
    background: color-mix(in srgb, var(--track) 11%, var(--paper));
  }
  .row::before,
  .row::after {
    content: "";
    position: absolute;
    inset-inline-start: calc(var(--time, 45px) + 44px);
    height: 50%;
    border-inline-start: 2px solid var(--track);
    opacity: 0.62;
  }
  .row::before {
    top: 0;
  }
  .row::after {
    bottom: 0;
  }
  .row:has(.trip)::before,
  .row:has(.trip)::after {
    border-inline-start-style: dashed;
  }
  .row:first-of-type::before,
  .row:last-of-type::after {
    display: none;
  }
  p {
    margin: 16px;
    color: var(--subtle);
  }
  .failed {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
  }
  .failed button {
    padding-inline: 10px;
    color: var(--accent);
    font-weight: 600;
  }
  .notice {
    margin: 0;
    padding: 6px 16px;
    color: var(--subtle);
    font-size: 12px;
  }
  .badges {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 3px;
    color: var(--subtle);
    font-size: 12px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .badge svg {
    width: 14px;
    height: 14px;
  }
  /* Details of the selected row, indented to the title column so the row it belongs to stays obvious. */
  .details {
    display: grid;
    gap: 6px;
    padding-block: 2px 12px;
    padding-inline: calc(var(--time, 45px) + 63px) 17px;
    background: color-mix(in srgb, var(--track) 10%, var(--paper));
    box-shadow: inset 3px 0 var(--track);
    font-size: 13px;
  }
  .details:dir(rtl),
  .row[aria-pressed="true"]:dir(rtl) {
    box-shadow: inset -3px 0 var(--track);
  }
  .details .line {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    color: var(--primary-text-color, #192f40);
  }
  .details .line svg {
    width: 16px;
    height: 16px;
    margin-top: 2px;
    color: var(--subtle);
  }
  .pair {
    white-space: nowrap;
  }
  .photos {
    display: flex;
    gap: 4px;
    /* Room for the focus ring, which the scroll container would clip. */
    padding: 3px;
    margin: -3px;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  .photos a {
    flex: none;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 6px;
    overflow: hidden;
    background: var(--divider-color, #e0e0e0);
    color: var(--primary-text-color, #192f40);
    text-decoration: none;
  }
  .photos a {
    position: relative;
  }
  .photos a svg {
    position: absolute;
    width: 24px;
    height: 24px;
    color: #fff;
    filter: drop-shadow(0 0 2px #000);
  }
  .photos img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-inline-start: -10px;
  }
  .actions button {
    padding-inline: 10px;
    color: var(--accent);
    font-weight: 600;
  }
  .zone {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 4px;
    margin-inline-start: 10px;
  }
  .zone .name {
    min-width: 0;
    overflow-wrap: anywhere;
    flex: 1 1 10em;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    text-align: start;
    font-weight: 400;
  }
  .zone .name small {
    color: var(--subtle);
    font-size: 12px;
  }
  .zone input {
    cursor: text;
    flex: 1 1 10em;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--divider-color, #ccc);
    border-radius: 6px;
    background: none;
    color: inherit;
    font: inherit;
  }
  /* Save and Cancel wrap together, never one without the other. */
  .zone .choices {
    display: flex;
    flex: none;
    gap: 4px;
  }
  .zone :is(.area, .note, [role="alert"]) {
    flex-basis: 100%;
    color: var(--subtle);
  }
  .zone [role="alert"] {
    color: var(--error-color, #db4437);
  }
  .saved {
    padding-inline: 10px;
    color: var(--subtle);
  }
  .fit {
    position: absolute;
    top: 80px;
    right: 10px;
    min-width: 29px;
    min-height: 29px;
    color: #344251;
    background: white;
    border-radius: 5px;
    box-shadow: 0 0 0 2px #0002;
  }
  route-timeline-map[dark] ~ .fit {
    filter: invert(0.9);
  }
  route-timeline-map:not([ready]) ~ .fit {
    visibility: hidden;
  }
  @media (hover: hover) {
    .fit:hover {
      background: #f0f4f6;
    }
  }
  @media (pointer: coarse) {
    button,
    nav button,
    .fit {
      min-height: 44px;
      min-width: 44px;
    }
  }
  [folded] section,
  [map-hidden] route-timeline-map,
  [map-hidden] .fit {
    display: none;
  }
  [map-hidden] aside {
    flex: 1;
  }
  :host([panel]) article[map-hidden] section,
  [map-hidden] section {
    max-height: none;
  }
  @container (min-width:660px) {
    article[grouped] .row {
      min-height: 56px;
      padding-block: 8px;
    }
    article[grouped] .row:has(.stay) {
      min-height: 62px;
    }
    article[grouped] strong {
      font-size: 14px;
    }
    article[grouped] .row:has(.trip) strong {
      font-weight: 500;
      color: var(--subtle);
    }
    article:not(.vertical):not([map-hidden]) route-timeline-map {
      height: var(--height, 620px);
    }
    article.auto:not([map-hidden]) aside {
      position: absolute;
      z-index: 1;
      inset-block-start: 16px;
      inset-inline-start: 16px;
      max-height: calc(100% - 32px);
      width: var(--panel-width);
      border-radius: 18px;
      overflow: hidden;
      box-shadow:
        0 4px 24px #152e4226,
        0 1px 4px #152e421a;
    }
    article:not(.vertical):not([map-hidden]) section {
      max-height: none;
    }
    article.horizontal:not([map-hidden]) aside {
      position: absolute;
      z-index: 1;
      inset-block: 0;
      inset-inline-start: 0;
      width: var(--panel-width);
    }
    article.horizontal:not([map-hidden]) route-timeline-map {
      margin-inline-start: var(--panel-width);
    }
  }
  :host([panel]) article:not(.vertical):not([map-hidden]) section {
    max-height: none;
  }
  @container (max-width:659px) {
    :host([panel]) article:not(.vertical):not([map-hidden]) section {
      max-height: 48dvh;
    }
  }
  article:dir(rtl) .fit {
    left: 10px;
    right: auto;
  }
  /* Two 44px zoom buttons reach past the desktop spot below them, so sit beside them instead. */
  @media (pointer: coarse) {
    .fit {
      top: 10px;
      right: 64px;
    }
    article:dir(rtl) .fit {
      left: 64px;
    }
  }
  @container (max-width:340px) {
    header,
    nav {
      padding-inline: 8px;
    }
    h2 {
      font-size: 16px;
    }
    h2 svg {
      display: none;
    }
    .row {
      padding-inline: 8px;
      gap: 6px;
    }
    .row::before,
    .row::after {
      inset-inline-start: calc(var(--time, 45px) + 29px);
    }
    .details {
      padding-inline: 8px;
    }
  }
`;
