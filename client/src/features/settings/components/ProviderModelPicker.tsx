import { useId, useMemo, useState, type Ref } from "react";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import { Check } from "@/shared/ui/icons";
import {
  Description,
  Field,
  FieldError,
  Input,
  Label,
} from "@/shared/ui/ui/Field";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { mergeModelOptions } from "../lib/providerPresets";

const MAX_SUGGESTIONS = 12;

type Props = {
  models: string[];
  candidates: string[];
  defaultModel: string;
  discovery: "idle" | "loading" | "ready" | "failed";
  error?: string;
  inputRef: Ref<HTMLInputElement>;
  zh: boolean;
  onDiscover: () => void;
  onChange: (models: string[]) => void;
  onDefaultChange: (model: string) => void;
};

export function ProviderModelPicker({
  models,
  candidates,
  defaultModel,
  discovery,
  error,
  inputRef,
  zh,
  onDiscover,
  onChange,
  onDefaultChange,
}: Props) {
  const [query, setQuery] = useState("");
  const defaultModelId = useId();
  const options = useMemo(
    () =>
      mergeModelOptions(models, candidates).map((id) => ({
        id,
        search: id.toLowerCase(),
      })),
    [models, candidates],
  );
  const value = query.trim();
  const search = value.toLowerCase();
  const suggestions = useMemo(() => {
    const exact = search
      ? options.find((option) => option.search === search)
      : undefined;
    const matches = exact ? [exact.id] : [];
    let hasMore = false;
    for (const option of options) {
      if (option === exact || !option.search.includes(search)) continue;
      if (matches.length === MAX_SUGGESTIONS) {
        hasMore = true;
        break;
      }
      matches.push(option.id);
    }
    return { matches, hasMore, manual: value && !exact ? value : undefined };
  }, [options, search, value]);

  function changeModels(next: string[]) {
    onChange(next);
    if (suggestions.manual && next.includes(suggestions.manual)) setQuery("");
  }

  return (
    <div className="space-y-3">
      <Field invalid={!!error}>
        <Label>{zh ? "模型" : "Models"}</Label>
        <Combobox
          multiple
          immediate
          value={models}
          onChange={changeModels}
          onClose={() => setQuery("")}
          invalid={!!error}
        >
          {({ open }) => (
            <>
              <ComboboxInput
                as={Input}
                ref={inputRef}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  zh ? "搜索或输入模型 ID" : "Search or enter a model ID"
                }
                value={query}
                onFocus={onDiscover}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              {(suggestions.matches.length > 0 || suggestions.manual) && (
                <ComboboxOptions
                  anchor="top start"
                  modal={false}
                  className="z-[1200] max-h-36 w-[var(--input-width)] [--anchor-gap:4px] overflow-y-auto rounded-lg border border-border bg-card p-1 text-sm text-card-foreground shadow-lg outline-none"
                >
                  {suggestions.matches.map((model) => (
                    <ComboboxOption
                      key={model}
                      value={model}
                      className="group flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 data-focus:bg-muted data-selected:text-primary"
                    >
                      <Check
                        size={14}
                        aria-hidden="true"
                        className="invisible shrink-0 group-data-selected:visible"
                      />
                      <span className="min-w-0 break-all">{model}</span>
                    </ComboboxOption>
                  ))}
                  {suggestions.manual && (
                    <ComboboxOption
                      value={suggestions.manual}
                      className="cursor-default break-all rounded-md px-2 py-1.5 data-focus:bg-muted"
                    >
                      {zh
                        ? `添加「${suggestions.manual}」`
                        : `Add “${suggestions.manual}”`}
                    </ComboboxOption>
                  )}
                </ComboboxOptions>
              )}
              {open && discovery === "loading" && (
                <Description
                  role="status"
                  className="flex items-center gap-1.5"
                >
                  <LoadingIcon size={12} />
                  {zh ? "正在获取模型…" : "Loading models…"}
                </Description>
              )}
              {open && discovery === "failed" && (
                <Description role="status">
                  {zh
                    ? "获取模型失败，可输入模型 ID。"
                    : "Could not load models. Enter a model ID."}
                </Description>
              )}
              {open && suggestions.hasMore && discovery !== "loading" && (
                <Description>
                  {zh
                    ? "输入关键词查看更多匹配项。"
                    : "Type to find more matches."}
                </Description>
              )}
            </>
          )}
        </Combobox>
        {models.length === 1 && (
          <span className="mt-0.5 w-fit max-w-full break-all rounded-md bg-muted px-2 py-1 text-xs text-foreground">
            {models[0]}
          </span>
        )}
        {error && <FieldError>{error}</FieldError>}
      </Field>
      {models.length > 1 && (
        <div className="grid gap-1.5">
          <Label htmlFor={defaultModelId}>
            {zh ? "默认模型" : "Default model"}
          </Label>
          <select
            id={defaultModelId}
            className="min-h-8 min-w-0 w-full rounded-lg border border-border/80 bg-card px-2.5 py-1.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            value={defaultModel}
            onChange={(event) => onDefaultChange(event.currentTarget.value)}
          >
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
