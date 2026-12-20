import {
  ArrowDown01Icon,
  Globe02Icon,
  Wifi01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { MobileGatewayStatus } from "#/../shared/mobile-settings";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { cn } from "#/lib/utils";

interface NetworkRow {
  /** The interface name, or null for automatic: what `setInterface` takes. */
  value: string | null;
  icon: IconSvgElement;
  title: string;
  description: string;
}

/** What each row of the picker says, from the pushed status. */
function rowsOf(status: MobileGatewayStatus): NetworkRow[] {
  // Automatic is LAN: the default route's Wi-Fi or Ethernet. While it listens,
  // `address` names what it resolved to.
  const resolved =
    status.interface === null && status.state === "listening" && status.address
      ? status.interfaces.find((item) => item.address === status.address)
      : undefined;
  const rows: NetworkRow[] = [
    {
      value: null,
      icon: Wifi01Icon,
      title: "Automatic (LAN)",
      description: resolved
        ? `Now ${resolved.name}, ${resolved.address}. Same network only.`
        : "Your Wi-Fi or Ethernet. Same network only.",
    },
    ...status.interfaces.map((item): NetworkRow => {
      const tailscale = item.kind === "tailscale";
      return {
        value: item.name,
        icon: tailscale ? Globe02Icon : Wifi01Icon,
        title: `${tailscale ? "Tailscale" : "LAN"}, ${item.name}`,
        description: tailscale
          ? `${item.address}. Reaches this Mac from anywhere on your tailnet.`
          : `${item.address}. Works on the same network only.`,
      };
    }),
  ];
  // A saved choice that is gone now still shows as chosen.
  if (
    status.interface &&
    !status.interfaces.some((item) => item.name === status.interface)
  )
    rows.push({
      value: status.interface,
      icon: Wifi01Icon,
      title: status.interface,
      description: "Not available now. Pick another network.",
    });
  return rows;
}

/**
 * The interface picker: the composer's permission menu, row for row. An icon,
 * a bold title and a muted line under it, in a wide popup that shows every
 * choice whole, the picked one tinted (`PermissionMenu`,
 * `composer.menus.tsx`).
 */
export function NetworkPicker({
  status,
  disabled,
  onChange,
}: {
  status: MobileGatewayStatus | null;
  disabled: boolean;
  onChange: (name: string | null) => void;
}) {
  const rows = status ? rowsOf(status) : [];
  const picked = rows.find((row) => row.value === (status?.interface ?? null));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            size="lg"
            variant="outline"
            className={SETTINGS_BUTTON}
            aria-label="Network"
          />
        }
      >
        {picked?.title ?? "Automatic (LAN)"}
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className="text-muted-foreground size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        sideOffset={6}
        // A gap between the rows: the picked one is tinted, and so is the one
        // under the pointer. Touching, the two would read as one block.
        className="flex w-[24rem] flex-col gap-1 p-1.5"
      >
        {rows.map((row) => (
          <DropdownMenuItem
            key={row.value ?? "auto"}
            onClick={() => onChange(row.value)}
            className={cn(
              "items-start gap-3 rounded-lg px-3 py-2.5",
              row === picked && "bg-foreground/[0.08]",
            )}
          >
            <HugeiconsIcon
              icon={row.icon}
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                {row.title}
              </span>
              <span className="text-muted-foreground text-xs leading-snug">
                {row.description}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
