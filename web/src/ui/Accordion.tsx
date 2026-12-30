import { Accordion } from "@base-ui/react/accordion";
import type { ReactNode } from "react";

export function DisclosureList({ children }: { children: ReactNode }) {
  return <Accordion.Root multiple keepMounted className="grid gap-3">{children}</Accordion.Root>;
}

export function Disclosure({ title, status, children, className }: {
  title: string;
  status: string;
  children: ReactNode;
  className?: string;
}) {
  return <Accordion.Item className={className}>
    <Accordion.Header>
      <Accordion.Trigger className="form-cell w-full text-start">
        <strong>{title}</strong><span>{status}</span>
      </Accordion.Trigger>
    </Accordion.Header>
    <Accordion.Panel>{children}</Accordion.Panel>
  </Accordion.Item>;
}
