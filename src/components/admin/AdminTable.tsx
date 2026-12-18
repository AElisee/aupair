"use client";
import { Fragment } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Loader2, MoreHorizontal, type LucideIcon } from "lucide-react";

/** Petites briques partagées par les tableaux du back-office (utilisateurs, modération, signalements). */

export const TH = "text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap";
export const TD = "px-5 py-3.5";

export function AdminAvatar({ name, src, size = "w-8 h-8" }: { name: string; src?: string | null; size?: string }) {
  return (
    <div className={`${size} bg-[#E87722] rounded-full flex items-center justify-center text-white text-xs font-medium shrink-0 overflow-hidden`}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="w-full h-full object-cover object-top" />
      ) : (
        name.charAt(0)
      )}
    </div>
  );
}

/** Date et heure exactes sur deux lignes (ex. 06/11/2026 · 14:32) */
export function AdminDateTime({ value, locale }: { value: string | number; locale: string }) {
  const d = new Date(value);
  return (
    <div className="whitespace-nowrap tabular-nums">
      <p className="text-xs text-gray-700">{d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" })}</p>
      <p className="text-xs text-gray-400">{d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</p>
    </div>
  );
}

/** Ouvre le détail d'un profil dans un nouvel onglet (comme l'icône « œil ») */
export function openAdminProfile(userId: string, role: string) {
  window.open(`/admin/profil/${userId}?role=${role}`, "_blank", "noopener,noreferrer");
}

/** Props d'une ligne de tableau cliquable (souris + touche Entrée) */
export function clickableRowProps(onOpen: () => void, title: string) {
  return {
    onClick: onOpen,
    onKeyDown: (e: React.KeyboardEvent<HTMLTableRowElement>) => {
      if (e.target === e.currentTarget && e.key === "Enter") onOpen();
    },
    tabIndex: 0,
    title,
    className: "hover:bg-gray-50 transition-colors cursor-pointer outline-none focus-visible:bg-[#FFF3E0]/60",
  };
}

/** Couleur de l'icône selon la nature de l'action */
export type RowActionTone = "blue" | "indigo" | "green" | "orange" | "amber" | "gray" | "red";

const TONE_CLASS: Record<RowActionTone, string> = {
  blue: "text-blue-600",
  indigo: "text-indigo-600",
  green: "text-green-600",
  orange: "text-orange-600",
  amber: "text-amber-600",
  gray: "text-gray-500",
  red: "text-red-600",
};

export type RowAction = {
  icon: LucideIcon;
  /** Couleur de l'icône (rouge par défaut si `danger`, gris sinon) */
  tone?: RowActionTone;
  label: string;
  onSelect: () => void;
  /** Action destructrice (rouge), précédée d'un séparateur */
  danger?: boolean;
  disabled?: boolean;
};

const MENU_ITEM =
  "flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-[#1A1A2E] outline-none cursor-pointer data-[highlighted]:bg-[#FFF3E0] data-[highlighted]:text-[#E87722] data-[disabled]:opacity-40 data-[disabled]:cursor-not-allowed";
const MENU_ITEM_DANGER = `${MENU_ITEM} !text-red-600 data-[highlighted]:!bg-red-50`;

/**
 * Cellule « Actions » : bouton ⋯ ouvrant un menu (icône + texte).
 * Arrête la propagation des clics pour ne pas déclencher le clic de la ligne
 * (les événements React traversent le portail du menu).
 */
export function RowActionsMenu({ actions, busy, label, className = "" }: {
  actions: RowAction[];
  busy?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <td className={`px-5 py-3.5 text-right ${className}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {actions.length === 0 ? null : busy ? (
        <Loader2 className="w-5 h-5 animate-spin text-[#E87722] inline-block m-1.5" />
      ) : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            className="p-1.5 rounded-lg text-gray-400 hover:text-[#1A1A2E] hover:bg-gray-100 outline-none focus-visible:ring-2 focus-visible:ring-[#E87722]/40 data-[state=open]:bg-gray-100 data-[state=open]:text-[#1A1A2E]"
            aria-label={label}
            title={label}
          >
            <MoreHorizontal className="w-5 h-5" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-50 min-w-56 p-1.5 rounded-xl bg-white border border-gray-100 shadow-[0_10px_30px_-12px_rgba(26,26,46,0.3)]"
            >
              {actions.map(({ icon: Icon, label: itemLabel, onSelect, danger, disabled, tone }, i) => (
                <Fragment key={itemLabel}>
                  {danger && i > 0 && !actions[i - 1].danger && <DropdownMenu.Separator className="my-1 h-px bg-gray-100" />}
                  <DropdownMenu.Item className={danger ? MENU_ITEM_DANGER : MENU_ITEM} disabled={disabled} onSelect={onSelect}>
                    <Icon className={`w-4 h-4 shrink-0 ${TONE_CLASS[tone ?? (danger ? "red" : "gray")]}`} />
                    {itemLabel}
                  </DropdownMenu.Item>
                </Fragment>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </td>
  );
}
