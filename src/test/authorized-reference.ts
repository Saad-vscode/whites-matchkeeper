/** TEST ONLY: composition, not a persistent adapter or installation authenticator. */
import { OfflineAuthorizer, type AuthorizationHandle, type CurrentAuthorization } from "../lib/authorization/capability";
import { parseCommand, type Command, type Outcome } from "../lib/protocol/protocol";
import { ReferenceAuthority, type Prepared, type Fault } from "./protocol-reference";
import type { OperationName } from "../lib/authority-foundation-contracts";

export class AuthorizedReference {
  private handles = new WeakMap<object, {command: Command; evidence: AuthorizationHandle; prepared: Prepared<OperationName>}>();
  constructor(private host: ReferenceAuthority, private verifier: OfflineAuthorizer,
    private current: (command: Command) => CurrentAuthorization) {}
  async prepare(input: unknown, credential: unknown): Promise<object> {
    const command = parseCommand(input);
    const evidence = await this.verifier.prepareSubmission(command,credential,()=>this.current(command));
    const prepared = await this.host.prepare(command);
    const handle = Object.freeze({}); this.handles.set(handle,{command,evidence,prepared}); return handle;
  }
  commit(handle: object, fault?: Fault): Outcome {
    const entry = this.handles.get(handle);
    if (!entry) throw new Error("foreign/forged preparation");
    const {command,evidence,prepared} = entry;
    return this.host.commit(prepared,fault,{
      receipt: () => this.verifier.revalidateReceipt(evidence,command,this.current(command)),
      mutation: () => this.verifier.revalidate(evidence,command,this.current(command)),
    });
  }
  async recover(input: unknown, credential: unknown) {
    const command = parseCommand(input);
    const evidence = await this.verifier.prepareRecovery(command,credential,()=>this.current(command));
    return this.host.recover(command,()=>this.verifier.revalidateReceipt(evidence,command,this.current(command)));
  }
}
