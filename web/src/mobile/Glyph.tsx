import { Icon, isIconName } from "../ui/Icon.tsx";

export function Glyph({ name, className }: { name: string; className?: string }) {
  if (!isIconName(name)) return null;
  return <Icon name={name} className={className ? "ic " + className : "ic"} />;
}
