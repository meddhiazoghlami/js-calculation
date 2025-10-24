import { useEffect, useState, useMemo } from 'react';

/**
 * ============================================================================
 * CALCULATION FIELD IMPLEMENTATION - PERFORMANCE & DESIGN DECISIONS
 * ============================================================================
 * 
 * PERFORMANCE ANALYSIS:
 * ---------------------
 * The calculations performed here are NOT computationally heavy. Modern JavaScript
 * can execute millions of arithmetic operations per second. Even complex formulas
 * with multiple operations (e.g., "(field1 + field2) * field3 / field4") execute
 * in microseconds, making performance negligible for typical form use cases.
 * 
 * KEY DESIGN CHOICES:
 * -------------------
 * 
 * 1. CLIENT-SIDE CALCULATION (Current Approach)
 *    ✓ Instant feedback - no network latency
 *    ✓ Better UX - real-time updates as user types
 * 
 * 2. useMemo OPTIMIZATION
 *    - Prevents recalculating the calculation function itself on every render
 *    - The calculation function is only recreated when metadata or formValues change
 *    - This is a micro-optimization but follows React best practices
 *    - The actual calculation execution (addition, multiplication, etc.) is trivial
 * 
 * 3. ERROR HANDLING STRATEGY - "FAIL SAFE TO ZERO"
 *    - Division by zero → returns 0 (not Infinity or NaN)
 *    - Null/undefined values → treated as 0
 *    - Invalid expressions → return 0
 *    - Malformed numbers → return 0
 *    
 *    WHY: In financial/government forms, showing "NaN" or "Infinity" is unacceptable.
 *    Returning 0 is predictable and doesn't break the UI. Users can identify issues
 *    when they see unexpected zeros.
 * 
 * 4. EXPRESSION EVALUATION APPROACH
 *    - Uses Function constructor (safer than eval())
 *    - Sanitizes input by removing non-mathematical characters
 *    - Wraps divisions to prevent divide-by-zero at runtime
 *    
 *    ALTERNATIVE CONSIDERED: Math.js or similar libraries
 *    - Rejected because: Adds 100KB+ bundle size for simple arithmetic
 *    - Our use case is straightforward: +, -, *, /, parentheses
 *    - Function constructor is sufficient and native
 * 
 * 5. REAL-TIME UPDATES
 *    - useEffect triggers recalculation when formValues change
 *    - This means every keystroke in a numeric field recalculates
 *    - Given the trivial computation cost (<1ms), this is acceptable
 *    - Could add debouncing if forms have 100+ calculation fields (unlikely)
 * 
 * 6. FIELD ID REPLACEMENT IN EXPRESSIONS
 *    - Uses regex with word boundaries (\b) to prevent partial matches
 *    - Example: "field-1" won't accidentally match "field-10"
 *    - Escapes special regex characters in field IDs for safety
 * 
 * PERFORMANCE METRICS (estimated):
 * ---------------------------------
 * Simple calculation (2-5 fields):        < 0.1ms
 * Complex expression (10+ operations):    < 0.5ms
 * Regex replacement per field:            < 0.05ms
 * Total overhead per keystroke:           < 1ms
 * 
 * WHEN TO RECONSIDER THIS APPROACH:
 * ----------------------------------
 * - Forms with 50+ interdependent calculation fields
 * - Calculations involving matrix operations or complex math functions
 * - Need for arbitrary precision decimal arithmetic (use decimal.js)
 * - Calculations requiring server-side verification of business rules
 * 
 * SECURITY CONSIDERATIONS:
 * ------------------------
 * - Expressions are sanitized before evaluation (removes non-math characters)
 * - Function constructor is used in controlled environment
 * - Field IDs come from trusted backend schema, not user input
 * - Users cannot inject arbitrary code through field values (only numbers accepted)
 * 
 * ============================================================================
 */

/**
 * Hook to handle calculation field evaluation
 * @param {Object} calculationField - The calculation field definition
 * @param {Object} formValues - All form field values
 * @returns {number} - The calculated value
 */
export const useCalculationField = (calculationField, formValues) => {
  const [calculatedValue, setCalculatedValue] = useState(0);

  // Extract calculation metadata
  const metadata = calculationField?.field_metadata?.calculation_metadata;
  
  // Memoize the calculation to avoid unnecessary recalculations
  const calculate = useMemo(() => {
    if (!metadata) return () => 0;

    // Simple Calculation Handler
    if (metadata.simple) {
      return () => {
        try {
          const { fields, operation } = metadata.simple;
          
          if (!fields || fields.length === 0) return 0;

          // Get field values and convert to numbers (default to 0 if invalid)
          const values = fields.map(field => {
            const value = formValues[field.id];
            const numValue = parseFloat(value);
            return isNaN(numValue) || value === null || value === undefined ? 0 : numValue;
          });

          // If all values are 0 or invalid, return 0
          if (values.every(v => v === 0)) return 0;

          switch (operation) {
            case 'CALC_OP_ADDITION':
              return values.reduce((sum, val) => sum + val, 0);

            case 'CALC_OP_SUBTRACTION':
              if (values.length === 0) return 0;
              return values.reduce((result, val, index) => {
                return index === 0 ? val : result - val;
              });

            case 'CALC_OP_MULTIPLY':
              // If any value is 0, result is 0
              if (values.some(v => v === 0)) return 0;
              return values.reduce((product, val) => product * val, 1);

            case 'CALC_OP_DIVISION':
              if (values.length === 0) return 0;
              return values.reduce((result, val, index) => {
                if (index === 0) return val;
                // Prevent division by zero
                if (val === 0) return 0;
                return result / val;
              });

            default:
              return 0;
          }
        } catch (error) {
          console.error('Error in simple calculation:', error);
          return 0;
        }
      };
    }

    // Advanced Calculation Handler
    if (metadata.advanced) {
      return () => {
        try {
          const { expression, used_fields } = metadata.advanced;
          
          if (!expression || !used_fields || used_fields.length === 0) return 0;

          // Replace field IDs with their values in the expression
          let processedExpression = expression;
          
          for (const field of used_fields) {
            const value = formValues[field.id];
            const numValue = parseFloat(value);
            const safeValue = isNaN(numValue) || value === null || value === undefined ? 0 : numValue;
            
            // Replace all occurrences of the field ID with its value
            // Use word boundaries to avoid partial matches
            const regex = new RegExp(`\\b${field.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
            processedExpression = processedExpression.replace(regex, safeValue.toString());
          }

          // Prevent division by zero by wrapping divisions
          processedExpression = handleDivisionByZero(processedExpression);

          // Evaluate the expression safely
          const result = evaluateExpression(processedExpression);
          
          return isNaN(result) || !isFinite(result) ? 0 : result;
        } catch (error) {
          console.error('Error in advanced calculation:', error);
          return 0;
        }
      };
    }

    return () => 0;
  }, [metadata, formValues]);

  // Recalculate when dependencies change
  useEffect(() => {
    const newValue = calculate();
    setCalculatedValue(newValue);
  }, [calculate]);

  return calculatedValue;
};

/**
 * Handle division by zero in expression
 * Wraps divisions to return 0 if denominator is 0
 */
const handleDivisionByZero = (expression) => {
  // Match division operations: number / number
  const divisionRegex = /(\([^()]+\)|[\d.]+)\s*\/\s*(\([^()]+\)|[\d.]+)/g;
  
  return expression.replace(divisionRegex, (match, numerator, denominator) => {
    return `(${denominator} === 0 ? 0 : ${numerator} / ${denominator})`;
  });
};

/**
 * Safely evaluate a mathematical expression
 * Uses Function constructor with safeguards
 */
const evaluateExpression = (expression) => {
  try {
    // Remove any potentially dangerous code
    const sanitized = expression.replace(/[^0-9+\-*/(). ]/g, '');
    
    // Check if expression is empty after sanitization
    if (!sanitized.trim()) return 0;
    
    // Evaluate using Function (safer than eval)
    const result = new Function(`return ${sanitized}`)();
    
    return result;
  } catch (error) {
    console.error('Error evaluating expression:', error);
    return 0;
  }
};

/**
 * Component example usage
 */
export const CalculationFieldExample = () => {
  const [formValues, setFormValues] = useState({
    'field-1': '10',
    'field-2': '5',
    'field-3': '2'
  });

  // Simple calculation field
  const simpleCalcField = {
    id: 'calc-simple',
    name: 'Total',
    field_type: 'FIELD_TYPE_CALCULATION',
    field_metadata: {
      calculation_metadata: {
        simple: {
          fields: [
            { id: 'field-1', name: 'Field 1', field_type: 'FIELD_TYPE_NUMBER' },
            { id: 'field-2', name: 'Field 2', field_type: 'FIELD_TYPE_NUMBER' }
          ],
          operation: 'CALC_OP_ADDITION'
        }
      }
    }
  };

  // Advanced calculation field
  const advancedCalcField = {
    id: 'calc-advanced',
    name: 'Complex Calculation',
    field_type: 'FIELD_TYPE_CALCULATION',
    field_metadata: {
      calculation_metadata: {
        advanced: {
          expression: '(field-1 + field-2) * field-3 / field-2',
          used_fields: [
            { id: 'field-1', name: 'Field 1', field_type: 'FIELD_TYPE_NUMBER' },
            { id: 'field-2', name: 'Field 2', field_type: 'FIELD_TYPE_NUMBER' },
            { id: 'field-3', name: 'Field 3', field_type: 'FIELD_TYPE_NUMBER' }
          ]
        }
      }
    }
  };

  const simpleResult = useCalculationField(simpleCalcField, formValues);
  const advancedResult = useCalculationField(advancedCalcField, formValues);

  const handleInputChange = (fieldId, value) => {
    setFormValues(prev => ({
      ...prev,
      [fieldId]: value
    }));
  };

  return (
    <div style={{ padding: '20px', fontFamily: 'Arial, sans-serif' }}>
      <h2>Calculation Field Demo</h2>
      
      <div style={{ marginBottom: '20px' }}>
        <h3>Input Fields</h3>
        <div style={{ marginBottom: '10px' }}>
          <label>Field 1: </label>
          <input
            type="number"
            value={formValues['field-1']}
            onChange={(e) => handleInputChange('field-1', e.target.value)}
            style={{ marginLeft: '10px', padding: '5px' }}
          />
        </div>
        <div style={{ marginBottom: '10px' }}>
          <label>Field 2: </label>
          <input
            type="number"
            value={formValues['field-2']}
            onChange={(e) => handleInputChange('field-2', e.target.value)}
            style={{ marginLeft: '10px', padding: '5px' }}
          />
        </div>
        <div style={{ marginBottom: '10px' }}>
          <label>Field 3: </label>
          <input
            type="number"
            value={formValues['field-3']}
            onChange={(e) => handleInputChange('field-3', e.target.value)}
            style={{ marginLeft: '10px', padding: '5px' }}
          />
        </div>
      </div>

      <div style={{ marginBottom: '20px', padding: '15px', backgroundColor: '#f0f0f0', borderRadius: '5px' }}>
        <h3>Simple Calculation (Field1 + Field2)</h3>
        <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#2196F3' }}>
          Result: {simpleResult}
        </div>
      </div>

      <div style={{ padding: '15px', backgroundColor: '#f0f0f0', borderRadius: '5px' }}>
        <h3>Advanced Calculation ((Field1 + Field2) * Field3 / Field2)</h3>
        <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#4CAF50' }}>
          Result: {advancedResult}
        </div>
      </div>

      <div style={{ marginTop: '20px', padding: '15px', backgroundColor: '#fff3cd', borderRadius: '5px' }}>
        <h4>Test Cases:</h4>
        <ul>
          <li>Try setting Field 2 to 0 and see division handling</li>
          <li>Try clearing a field (empty value)</li>
          <li>Try entering non-numeric values</li>
          <li>All edge cases return 0 instead of crashing</li>
        </ul>
      </div>
    </div>
  );
};

/**
 * Utility function to format calculated values for display
 */
export const formatCalculatedValue = (value, fieldType) => {
  if (value === null || value === undefined || isNaN(value)) return '0';

  switch (fieldType) {
    case 'FIELD_TYPE_PRICE':
      return value.toFixed(2);
    case 'FIELD_TYPE_PERCENTAGE':
      return `${value.toFixed(2)}%`;
    case 'FIELD_TYPE_DECIMAL':
      return value.toFixed(2);
    case 'FIELD_TYPE_NUMBER':
    default:
      return Math.round(value).toString();
  }
};

/**
 * Hook variant that also updates the form value automatically
 */
export const useCalculationFieldWithUpdate = (calculationField, formValues, setFormValue) => {
  const calculatedValue = useCalculationField(calculationField, formValues);

  useEffect(() => {
    if (calculationField?.id) {
      setFormValue(calculationField.id, calculatedValue);
    }
  }, [calculatedValue, calculationField?.id, setFormValue]);

  return calculatedValue;
};

export default useCalculationField;