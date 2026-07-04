/**
 * FormField Component
 * Reusable form field for configuration inputs
 */

interface FormFieldProps {
  label: string;
  value: number | string | boolean;
  onChange: (value: any) => void;
  type?: 'number' | 'text' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  description?: string;
  unit?: string;
  disabled?: boolean;
}

export function FormField({
  label,
  value,
  onChange,
  type = 'number',
  min,
  max,
  step,
  description,
  unit,
  disabled = false,
}: FormFieldProps) {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (type === 'boolean') {
      onChange(e.target.checked);
    } else if (type === 'number') {
      const numValue = parseFloat(e.target.value);
      onChange(isNaN(numValue) ? 0 : numValue);
    } else {
      onChange(e.target.value);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="block text-sm font-semibold text-gray-300">{label}</label>
        {unit && <span className="text-xs text-blue-400">{unit}</span>}
      </div>

      {type === 'boolean' ? (
        <div className="flex items-center">
          <input
            type="checkbox"
            checked={value as boolean}
            onChange={handleChange}
            disabled={disabled}
            className="h-4 w-4 text-blue-500 focus:ring-blue-500 bg-gray-800 border-gray-600 rounded"
          />
          <span className="ml-2 text-sm text-gray-300">
            {value ? 'Enabled' : 'Disabled'}
          </span>
        </div>
      ) : (
        <input
          type={type}
          value={value as string | number}
          onChange={handleChange}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 disabled:bg-gray-900/40 disabled:cursor-not-allowed disabled:text-gray-500 placeholder-gray-500"
        />
      )}

      {description && (
        <p className="text-xs text-gray-400 mt-1">{description}</p>
      )}
    </div>
  );
}
