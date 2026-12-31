// What a type's own viewer finds in the browser, see viewer in "artifacts/type". Types only: the script itself is
// a file of yours that is bundled on its own and handed to the type as text.
//
//   import type {} from "artifacts/viewer";
//   artifact.viewer<{ text: string }>((element, now) => {
//     const drawing = draw(element, now.data.text, { dark: now.theme === "dark", onMove: (id, x, y) => artifact.run("move", { id, x, y }) });
//     return { update: (now) => drawing.show(now.data.text, now.theme === "dark"), end: () => drawing.destroy() };
//   });

/** Everything there is to know at one moment. The data is a copy, so do with it what you like. */
export interface Now<D = unknown> {
  /** What the type's viewer.data returned, for the document, draft or earlier version that is on show. */
  data: D;
  /**
   * Only for a type whose viewer has compares, and only while the reader wants to see what changed. Then there are two
   * versions to show at once: this one, and data, which is what came of it. In a draft they are main as it is now, and
   * main with the draft merged into it. In an earlier version they are that version, and now. Both are live, and made by
   * the same viewer.data, so what is the same thing has the same ID in both. Nothing is editable then.
   */
  before?: D;
  /**
   * Whether commands can run at the moment. Not for somebody who may only view, nor in an earlier version, a merged
   * draft or a comparison. The server checks it again, so this only decides what to offer. It can change while the viewer runs.
   */
  editable: boolean;
  /** What is on show, whether the page around it or the reader's system decided it. */
  theme: "light" | "dark";
  /** The name of whoever is looking. */
  user: string;
  /**
   * What was just changed and by whom, to light it up in that person's color. null when it is something else that is new.
   * Elements of HTML with data-id="<id>" light up by themselves, if they are there when start or update returns.
   */
  changed: { ids: string[]; by: string; color: string } | null;
}

/** What start returns. */
export interface Running<D = unknown> {
  /**
   * Something is new: the data, what it is compared with, the theme, or whether it is editable. Left out, or when it throws, the viewer is ended
   * and started again. Then whatever only it knows is lost, such as how far somebody has zoomed in.
   */
  update?(now: Now<D>): void;
  /** Stop timers and give back what it holds. Its element is taken away after. Not called when the whole page goes. */
  end?(): void;
}

export interface ViewerSide {
  /**
   * Says how to draw the document. Call it once, as soon as the script runs. start is called with an empty element in
   * the body and draws at once, so it can't be async. When it throws, the type's plain view is on show instead, the
   * error is reported, and the next change tries again.
   */
  viewer<D = unknown>(start: (element: HTMLElement, now: Now<D>) => Running<D> | void): void;
  /**
   * Runs one of the type's commands that is marked inView, in the name of whoever is looking. Resolves when the server
   * has answered: with ok false and the reason when it was refused, which the reader also sees. The change itself comes
   * as an update, like anybody's. Until then others' updates don't have it yet. An input may be up to 200 KB, and there
   * may be 20 a second, so while somebody drags, send only where it ends.
   */
  run(command: string, input?: object): Promise<{ ok: boolean; text: string }>;
  /**
   * What the reader has selected, for an agent they talk to. Text that is marked inside elements with data-id counts by
   * itself, until this is called.
   */
  select(ids: string[], text?: string): void;
  /** The address of a stored picture that the data names as image:... An address runs out, so ask again in each update. */
  image(ref: string | null | undefined): string;
}

declare global {
  /** Only in the script of a type's viewer. */
  var artifact: ViewerSide;
}
