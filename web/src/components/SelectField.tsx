import { Icon } from "./Icons.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import "./SelectField.css";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectFieldProps<T extends string> {
  id: string;
  labelId: string;
  options: readonly SelectOption<T>[];
  value: T;
  onChange: (value: T) => void;
  onBlur?: () => void;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  triggerRef?: Ref<HTMLButtonElement>;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null) {
  if (typeof ref === "function") {
    ref(node);
  } else if (ref) {
    ref.current = node;
  }
}

export function SelectField<T extends string>({
  id,
  labelId,
  options,
  value,
  onChange,
  onBlur,
  disabled = false,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  triggerRef,
}: SelectFieldProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();
  const triggerEl = useRef<HTMLButtonElement | null>(null);
  const listEl = useRef<HTMLUListElement | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const repositionRef = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const typeaheadBuffer = useRef("");
  const typeaheadTime = useRef(0);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const active = Math.min(activeIndex, Math.max(0, options.length - 1));
  const activeOption = open ? options[active] : undefined;
  const activeOptionId = activeOption ? `${listboxId}-option-${active}` : undefined;
  const selectedOption = options[selectedIndex];

  useEffect(() => {
    const list = listEl.current;
    if (!list) return;
    const handleToggle = (event: Event) => {
      const state = (event as Event & { newState?: string }).newState;
      if (state === "closed") setOpen(false);
    };
    list.addEventListener("toggle", handleToggle);
    return () => list.removeEventListener("toggle", handleToggle);
  }, []);

  useLayoutEffect(() => {
    const list = listEl.current;
    const trigger = triggerEl.current;
    if (!list || !trigger) return;
    if (!open) {
      if (list.matches(":popover-open")) list.hidePopover();
      return;
    }
    if (!list.matches(":popover-open")) list.showPopover();

    let naturalHeight = 0;
    let measuredWidth = -1;
    let measuredOptions: readonly SelectOption<T>[] | null = null;
    let measuredLength = -1;
    let frame = 0;

    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewLeft = viewport?.offsetLeft ?? 0;
      const viewTop = viewport?.offsetTop ?? 0;
      const viewWidth = viewport?.width ?? document.documentElement.clientWidth;
      const viewHeight = viewport?.height ?? window.innerHeight;
      const viewRight = viewLeft + viewWidth;
      const viewBottom = viewTop + viewHeight;
      const margin = 8;
      const gap = 6;
      const width = Math.min(rect.width, Math.max(0, viewWidth - margin * 2));
      const left = Math.min(Math.max(rect.left, viewLeft + margin), Math.max(viewLeft + margin, viewRight - margin - width));
      list.style.width = `${width}px`;
      list.style.left = `${left}px`;
      const currentOptions = optionsRef.current;
      if (measuredWidth !== width || measuredOptions !== currentOptions || measuredLength !== currentOptions.length) {
        list.style.maxHeight = "none";
        naturalHeight = list.scrollHeight;
        measuredWidth = width;
        measuredOptions = currentOptions;
        measuredLength = currentOptions.length;
      }
      const below = viewBottom - rect.bottom - gap - margin;
      const above = rect.top - gap - margin - viewTop;
      const placeAbove = below < naturalHeight && above > below;
      const maxHeight = Math.max(0, placeAbove ? above : below);
      list.style.maxHeight = `${maxHeight}px`;
      const height = Math.min(naturalHeight, maxHeight);
      const top = placeAbove
        ? Math.max(viewTop + margin, rect.top - gap - height)
        : Math.min(rect.bottom + gap, viewBottom - margin - height);
      list.style.top = `${Math.max(viewTop + margin, top)}px`;
      list.dataset.placement = placeAbove ? "above" : "below";
    };

    repositionRef.current = () => {
      const currentOptions = optionsRef.current;
      if (measuredOptions === currentOptions && measuredLength === currentOptions.length) return;
      position();
    };
    position();
    const schedulePosition = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        position();
      });
    };
    const handleScroll = (event: Event) => {
      if (event.target === list) return;
      schedulePosition();
    };
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", handleScroll, true);
    window.visualViewport?.addEventListener("resize", schedulePosition);
    window.visualViewport?.addEventListener("scroll", schedulePosition);
    return () => {
      repositionRef.current = null;
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", handleScroll, true);
      window.visualViewport?.removeEventListener("resize", schedulePosition);
      window.visualViewport?.removeEventListener("scroll", schedulePosition);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    repositionRef.current?.();
  }, [open, options, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = listEl.current;
    const option = list?.querySelector<HTMLElement>(`#${CSS.escape(`${listboxId}-option-${active}`)}`);
    if (!list || !option) return;
    const optionRect = option.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top;
    else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom;
  }, [open, active, listboxId]);

  function openPopup() {
    if (disabled || !options.length) return;
    triggerEl.current?.focus({ preventScroll: true });
    setActiveIndex(selectedIndex);
    setOpen(true);
  }

  function closePopup(focusTrigger = false) {
    const list = listEl.current;
    if (list?.matches(":popover-open")) list.hidePopover();
    setOpen(false);
    if (focusTrigger) triggerEl.current?.focus({ preventScroll: true });
  }

  function selectOption(option: SelectOption<T>) {
    closePopup(true);
    if (option.value !== value) onChange(option.value);
  }

  function handleTriggerPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || event.button !== 0) return;
    if (open || listEl.current?.matches(":popover-open")) {
      suppressClick.current = true;
      closePopup(true);
    } else {
      suppressClick.current = false;
    }
  }

  function handleTriggerClick() {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (disabled) return;
    if (open || listEl.current?.matches(":popover-open")) closePopup();
    else openPopup();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    const { key, altKey, ctrlKey, metaKey } = event;
    if (key === "Escape") {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        closePopup(true);
      }
      return;
    }
    if (key === "Tab") {
      if (open) closePopup();
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      if (open) {
        const option = options[active];
        if (option) selectOption(option);
      } else {
        openPopup();
      }
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp" || key === "ArrowRight" || key === "ArrowLeft") {
      if (!open) {
        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          openPopup();
        }
        return;
      }
      if (!options.length) return;
      event.preventDefault();
      const delta = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
      setActiveIndex((index) => (Math.min(index, options.length - 1) + delta + options.length) % options.length);
      return;
    }
    if (key === "Home" || key === "End") {
      if (!open || !options.length) return;
      event.preventDefault();
      setActiveIndex(key === "Home" ? 0 : options.length - 1);
      return;
    }
    if (key.length === 1 && !ctrlKey && !metaKey && !altKey) {
      event.preventDefault();
      const now = Date.now();
      if (now - typeaheadTime.current > 700) typeaheadBuffer.current = "";
      typeaheadBuffer.current += key.toLocaleLowerCase("ru");
      typeaheadTime.current = now;
      const find = (query: string) =>
        options.findIndex((option) => option.label.toLocaleLowerCase("ru").startsWith(query));
      let match = find(typeaheadBuffer.current);
      if (match < 0 && typeaheadBuffer.current.length > 1) {
        typeaheadBuffer.current = typeaheadBuffer.current.slice(-1);
        match = find(typeaheadBuffer.current);
      }
      if (match < 0) return;
      if (!open) openPopup();
      setActiveIndex(match);
    }
  }

  return (
    <>
      <button
        ref={(node) => {
          triggerEl.current = node;
          assignRef(triggerRef, node);
        }}
        id={id}
        type="button"
        role="combobox"
        className="select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeOptionId}
        aria-labelledby={labelId}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onPointerDown={handleTriggerPointerDown}
        onClick={handleTriggerClick}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (open) closePopup();
          onBlur?.();
        }}
      >
        <span>{selectedOption?.label}</span>
        <Icon name="chevron-down" className="select-chevron" size={16} />
      </button>
      <ul
        ref={listEl}
        id={listboxId}
        role="listbox"
        popover="auto"
        className="select-list"
        aria-labelledby={labelId}
      >
        {options.map((option, index) => (
          <li
            key={option.value}
            id={`${listboxId}-option-${index}`}
            role="option"
            className="select-option"
            aria-selected={option.value === value}
            data-active={open && index === active ? "true" : undefined}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => selectOption(option)}
          >
            {option.label}
          </li>
        ))}
      </ul>
    </>
  );
}
