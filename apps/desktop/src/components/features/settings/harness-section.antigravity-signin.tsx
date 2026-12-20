import {
  Copy01Icon,
  Loading03Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { useCopy } from "#/hooks/use-copy";
import { idleLogin, useAntigravity } from "#/stores/antigravity";
import {
  ANTIGRAVITY_AUTH_LABELS,
  ANTIGRAVITY_AUTH_METHODS,
  type AntigravityAuthMethod,
  type HarnessInstance,
} from "../../../../shared/accounts";

function Spinner() {
  return (
    <HugeiconsIcon
      icon={Loading03Icon}
      className="text-muted-foreground size-3.5 animate-spin motion-reduce:animate-none"
      strokeWidth={1.5}
      aria-hidden="true"
    />
  );
}

/**
 * Sign one Antigravity account in (BE-25), opened from its row in Accounts:
 * the method, then the browser flow (open Google's page, paste the code or
 * the callback URL back) or the key and project fields. The sign-in itself
 * is the store's and main's; this dialog only draws it.
 *
 * Closes by itself once the account is signed in.
 */
export function AntigravitySignInDialog({
  instance,
  open,
  onClose,
}: {
  instance: HarnessInstance;
  open: boolean;
  onClose: () => void;
}) {
  const instanceId = instance.id;
  const signIn = useAntigravity((s) => s.signIns[instanceId]) ?? null;
  const login =
    useAntigravity((s) => s.logins[instanceId]) ?? idleLogin(instanceId);
  const startLogin = useAntigravity((s) => s.startLogin);
  const submitCode = useAntigravity((s) => s.submitCode);
  const cancelLogin = useAntigravity((s) => s.cancelLogin);
  const saveCredentials = useAntigravity((s) => s.saveCredentials);
  const [method, setMethod] = useState<AntigravityAuthMethod>(
    signIn?.method ?? "google",
  );
  const [code, setCode] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [project, setProject] = useState("");
  const [location, setLocation] = useState("");
  const [copied, copy] = useCopy();
  const waiting =
    login.state === "starting" ||
    login.state === "awaiting-code" ||
    login.state === "finishing";
  const browser = method === "google" || method === "enterprise";

  // Close when this dialog's own sign-in lands, not for a state it opened on.
  const wasSignedIn = useRef(!!signIn?.signedIn);
  const signedIn = !!signIn?.signedIn;
  useEffect(() => {
    if (signedIn && !wasSignedIn.current) onClose();
    wasSignedIn.current = signedIn;
  }, [signedIn, onClose]);

  const close = () => {
    if (waiting) void cancelLogin(instanceId);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid={`antigravity-sign-in-${instanceId}`}
      >
        <DialogHeader>
          <DialogTitle>Sign in {accountName(instance)}</DialogTitle>
          <DialogDescription>
            Choose how this account signs in. The sign-in is Lanework's own: it
            never touches ~/.gemini.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Select
            value={method}
            disabled={waiting}
            onValueChange={(next) => setMethod(next as AntigravityAuthMethod)}
          >
            <SelectTrigger aria-label="Sign-in method" className="w-full">
              <SelectValue>
                {(current: AntigravityAuthMethod | null) =>
                  current ? ANTIGRAVITY_AUTH_LABELS[current] : ""
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ANTIGRAVITY_AUTH_METHODS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {ANTIGRAVITY_AUTH_LABELS[entry]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {(method === "api-key" || method === "vertex") && (
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={
                method === "api-key" ? "Gemini API key" : "API key (optional)"
              }
              placeholder={
                method === "api-key" ? "Gemini API key" : "API key (optional)"
              }
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          )}
          {(method === "enterprise" || method === "vertex") && (
            <div className="flex gap-2">
              <Input
                aria-label="GCP project"
                placeholder="GCP project"
                value={project}
                onChange={(event) => setProject(event.target.value)}
              />
              <Input
                aria-label="GCP location"
                placeholder="Location, e.g. us-central1"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
              />
            </div>
          )}

          {browser && login.state === "awaiting-code" && (
            <div className="flex flex-col gap-2">
              <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))]">
                Your browser opened Google's sign-in. Approve it, then paste the
                code it shows, or the callback URL.
              </p>
              <Button
                size="lg"
                className={SETTINGS_BUTTON}
                variant="outline"
                onClick={() => copy("url", login.url)}
              >
                <HugeiconsIcon
                  icon={copied === "url" ? Tick02Icon : Copy01Icon}
                  className="size-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                {copied === "url" ? "Copied" : "Copy login URL"}
              </Button>
              <div className="flex gap-2">
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Code or callback URL"
                  placeholder="Paste the code or callback URL"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <Button
                  size="lg"
                  className={SETTINGS_BUTTON}
                  disabled={!code.trim()}
                  onClick={() => {
                    void submitCode(instanceId, code);
                    setCode("");
                  }}
                >
                  Submit
                </Button>
              </div>
            </div>
          )}

          {login.state === "failed" && (
            <p
              role="alert"
              className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))] whitespace-pre-line"
            >
              {login.message}
            </p>
          )}
        </div>
        <DialogFooter className="items-center">
          {waiting && login.state !== "awaiting-code" && <Spinner />}
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          {browser ? (
            <Button
              disabled={
                waiting ||
                (method === "enterprise" &&
                  !(project.trim() && location.trim()))
              }
              onClick={() =>
                void startLogin(
                  instanceId,
                  method as "google" | "enterprise",
                  method === "enterprise"
                    ? { project: project.trim(), location: location.trim() }
                    : undefined,
                )
              }
            >
              Sign in
            </Button>
          ) : (
            <Button
              disabled={
                method === "api-key"
                  ? !apiKey.trim()
                  : !apiKey.trim() && !(project.trim() && location.trim())
              }
              onClick={() =>
                void saveCredentials({
                  instanceId,
                  method: method as "api-key" | "vertex",
                  apiKey: apiKey.trim() || undefined,
                  gcpProject: project.trim() || undefined,
                  gcpLocation: location.trim() || undefined,
                }).then((saved) => saved && setApiKey(""))
              }
            >
              Sign in
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
