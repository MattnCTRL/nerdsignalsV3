/**
 * AlgorithmConfig Component
 * Form for editing algorithm configuration
 */

import { FormField } from '../FormField';

interface AlgorithmConfigProps {
  config: {
    signal_weights: {
      w_mr: number;
      w_rsi: number;
      w_mom: number;
      w_q: number;
    };
    transformation: {
      k: number;
      epsilon: number;
      a_rsi: number;
      a_s: number;
    };
    intensity: {
      beta: number;
      theta: number;
    };
    cascading: {
      lambda_min: number;
      lambda_max: number;
      p: number;
      F_max: number;
      gamma: number;
      e0: number;
    };
  };
  onUpdate: (updates: any) => void;
}

export function AlgorithmConfig({ config, onUpdate }: AlgorithmConfigProps) {
  const handleNestedUpdate = (section: string, field: string, value: any) => {
    onUpdate({
      [section]: {
        ...config[section as keyof typeof config],
        [field]: value,
      },
    });
  };

  return (
    <div className="space-y-8">
      {/* Info banner */}
      <div className="p-4 bg-blue-500/10 border border-blue-500/30 rounded-lg text-blue-300 shadow-[0_0_20px_rgba(59,130,246,0.15)] text-sm">
        <p className="font-bold mb-1 text-gray-200">Mathematical Cascading Algorithm Parameters</p>
        <p>
          These parameters control the core algorithm behavior including signal weights,
          transformations, intensity calculations, and cascading order flow.
        </p>
      </div>

      {/* Signal Weights */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Signal Weights
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Mean Reversion Weight (w_mr)"
            value={config.signal_weights.w_mr}
            onChange={(v) => handleNestedUpdate('signal_weights', 'w_mr', v)}
            step={0.1}
            description="Weight for mean reversion signal component"
          />
          <FormField
            label="RSI Weight (w_rsi)"
            value={config.signal_weights.w_rsi}
            onChange={(v) => handleNestedUpdate('signal_weights', 'w_rsi', v)}
            step={0.1}
            description="Weight for RSI signal component"
          />
          <FormField
            label="Momentum Weight (w_mom)"
            value={config.signal_weights.w_mom}
            onChange={(v) => handleNestedUpdate('signal_weights', 'w_mom', v)}
            step={0.1}
            description="Weight for momentum signal component"
          />
          <FormField
            label="Quality Weight (w_q)"
            value={config.signal_weights.w_q}
            onChange={(v) => handleNestedUpdate('signal_weights', 'w_q', v)}
            step={0.1}
            description="Weight for quality signal component"
          />
        </div>
      </div>

      {/* Transformation Parameters */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Transformation Parameters
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Volatility Normalization (k)"
            value={config.transformation.k}
            onChange={(v) => handleNestedUpdate('transformation', 'k', v)}
            step={0.1}
            min={0}
            description="Volatility normalization factor"
          />
          <FormField
            label="Stability Epsilon"
            value={config.transformation.epsilon}
            onChange={(v) => handleNestedUpdate('transformation', 'epsilon', v)}
            step={0.0001}
            min={0}
            description="Small constant for numerical stability"
          />
          <FormField
            label="RSI Sensitivity (a_rsi)"
            value={config.transformation.a_rsi}
            onChange={(v) => handleNestedUpdate('transformation', 'a_rsi', v)}
            step={0.1}
            min={0}
            description="RSI signal sensitivity factor"
          />
          <FormField
            label="Spread Penalty (a_s)"
            value={config.transformation.a_s}
            onChange={(v) => handleNestedUpdate('transformation', 'a_s', v)}
            step={1.0}
            min={0}
            description="Penalty factor for wide spreads"
          />
        </div>
      </div>

      {/* Intensity Parameters */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Intensity Parameters
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Slope (beta)"
            value={config.intensity.beta}
            onChange={(v) => handleNestedUpdate('intensity', 'beta', v)}
            step={0.5}
            min={0}
            description="Steepness of intensity function"
          />
          <FormField
            label="Do-Nothing Zone Width (theta)"
            value={config.intensity.theta}
            onChange={(v) => handleNestedUpdate('intensity', 'theta', v)}
            step={0.01}
            min={0}
            max={1}
            description="Width of the do-nothing zone around zero pressure"
          />
        </div>
      </div>

      {/* Cascading Parameters */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Cascading Parameters
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Min Order Rate (lambda_min)"
            value={config.cascading.lambda_min}
            onChange={(v) => handleNestedUpdate('cascading', 'lambda_min', v)}
            step={0.1}
            min={0}
            unit="orders/sec"
            description="Minimum order rate"
          />
          <FormField
            label="Max Order Rate (lambda_max)"
            value={config.cascading.lambda_max}
            onChange={(v) => handleNestedUpdate('cascading', 'lambda_max', v)}
            step={0.5}
            min={0}
            unit="orders/sec"
            description="Maximum order rate"
          />
          <FormField
            label="Rate Exponent (p)"
            value={config.cascading.p}
            onChange={(v) => handleNestedUpdate('cascading', 'p', v)}
            step={0.1}
            min={0}
            description="Exponent for order rate calculation"
          />
          <FormField
            label="Max Notional Flow (F_max)"
            value={config.cascading.F_max}
            onChange={(v) => handleNestedUpdate('cascading', 'F_max', v)}
            step={10}
            min={0}
            unit="USDC/sec"
            description="Maximum notional flow per second"
          />
          <FormField
            label="Size Exponent (gamma)"
            value={config.cascading.gamma}
            onChange={(v) => handleNestedUpdate('cascading', 'gamma', v)}
            step={0.1}
            min={0}
            description="Exponent for order size calculation"
          />
          <FormField
            label="Base Size (e0)"
            value={config.cascading.e0}
            onChange={(v) => handleNestedUpdate('cascading', 'e0', v)}
            step={0.1}
            min={0}
            description="Base order size multiplier"
          />
        </div>
      </div>

      {/* Warning banner */}
      <div className="p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg text-yellow-400 shadow-[0_0_15px_rgba(234,179,8,0.1)] text-sm">
        <p className="font-bold mb-1 text-gray-200">Warning:</p>
        <p>
          Changing algorithm parameters can significantly affect trading behavior and risk.
          Test changes thoroughly in a development environment before applying to production.
          A backup will be created automatically when you save.
        </p>
      </div>
    </div>
  );
}
