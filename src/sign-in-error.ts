/** Proof of who somebody is that is there but doesn't count. People can see the message. */
export class SignInError extends Error {
  constructor(readonly why: string, message: string) { super(message); this.name = "SignInError"; }
  /** Plugins come in a file of their own, with a copy of this class in it. So it goes by the name. */
  static is = (e: unknown): e is SignInError => e instanceof Error && e.name === "SignInError" && typeof (e as SignInError).why === "string";
}
