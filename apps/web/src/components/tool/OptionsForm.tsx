'use client';

import type { ChangeEvent } from 'react';

import type { ToolOptionsSchema } from '@berkasly/core';
import { messages } from '../../messages/id';

export interface OptionsFormProps {
  schema: ToolOptionsSchema;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  disabled?: boolean;
}

function optionValue(property: ToolOptionsSchema['properties'][string], value: unknown): string | number | boolean {
  if (value === undefined && property.default !== undefined) return property.default;
  if (value === undefined) return property.type === 'boolean' ? false : '';
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : '';
}

function updateValue(
  event: ChangeEvent<HTMLInputElement | HTMLSelectElement>,
  property: ToolOptionsSchema['properties'][string]
): string | number | boolean | undefined {
  if (property.type === 'boolean') return (event.target as HTMLInputElement).checked;
  if (property.type === 'number' || property.type === 'integer') {
    return event.target.value === '' ? undefined : Number(event.target.value);
  }
  return event.target.value;
}

export default function OptionsForm({ schema, value, onChange, disabled = false }: Readonly<OptionsFormProps>) {
  const properties = Object.entries(schema.properties);

  function isVisible(property: ToolOptionsSchema['properties'][string]): boolean {
    return property.showWhen === undefined || value[property.showWhen.field] === property.showWhen.equals;
  }

  function changeValue(name: string, nextValue: string | number | boolean | undefined): void {
    const next = { ...value, [name]: nextValue };
    for (const [fieldName, field] of properties) {
      if (field.showWhen?.field !== name) continue;
      if (field.showWhen.equals === nextValue) {
        if (next[fieldName] === undefined && field.default !== undefined) next[fieldName] = field.default;
      } else {
        delete next[fieldName];
      }
    }
    onChange(next);
  }

  if (properties.length === 0) {
    return (
      <section aria-labelledby="options-title">
        <h2 id="options-title">{messages.tool.optionsTitle}</h2>
        <p className="tool-muted">{messages.tool.noOptions}</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="options-title">
      <h2 id="options-title">{messages.tool.optionsTitle}</h2>
      <div className="options-fields">
        {properties.map(([name, property]) => {
          if (!isVisible(property)) return null;
          const id = `option-${name}`;
          const current = optionValue(property, value[name]);
          const descriptionId = property.description === undefined ? undefined : `${id}-description`;
          const common = {
            id,
            name,
            disabled,
            required: schema.required?.includes(name) ?? false,
            'aria-describedby': descriptionId
          };


          return (
            <div className="option-field" key={name}>
              <label htmlFor={id}>{property.title}</label>
              {property.enum !== undefined ? (
                <select {...common} value={String(current)} onChange={(event) => changeValue(name, updateValue(event, property))}>
                  {property.enum.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
                </select>
              ) : property.type === 'boolean' ? (
                <label className="option-checkbox">
                  <input {...common} type="checkbox" checked={current === true} onChange={(event) => changeValue(name, updateValue(event, property))} />
                  <span>{property.title}</span>
                </label>
              ) : (
                <input
                  {...common}
                  type={property.type === 'number' || property.type === 'integer' ? 'number' : 'text'}
                  value={String(current)}
                  min={property.minimum}
                  max={property.maximum}
                  onChange={(event) => changeValue(name, updateValue(event, property))}
                />
              )}
              {property.description !== undefined && <p id={descriptionId} className="option-description">{property.description}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
