# The Self-Annealing Autonomous Agent Architecture

## Executive Summary

This document defines the architecture and implementation guidelines for building self-annealing autonomous agents using the DOE (Directive, Orchestration, Execution) Framework. The goal is to create reliable, self-improving AI agents that learn from failures and continuously optimize their own performance.

---

## 1. Foundational Concepts

### 1.1 The DOE Framework

The DOE architecture separates concerns into three distinct layers:

**Directive Layer (WHAT)**
- Stores high-level instructions, intent, goals, and Standard Operating Procedures (SOPs)
- Written in natural language, typically Markdown format
- Contains no executable code
- Defines business logic and decision criteria
- **Location**: `/directives/` folder

**Orchestration Layer (WHO)**
- The AI agent itself (LLM) acting as decision-maker and router
- Reads directives and coordinates execution
- Handles errors and asks for clarification
- **Critical Function**: Implements self-annealing by updating directives with learnings
- Routes requests to appropriate execution scripts

**Execution Layer (HOW)**
- Contains deterministic, robust Python scripts
- Stores environment variables and API tokens (.env files)
- Performs actual business tasks: API calls, data processing, file operations
- Leverages AI's strength in code generation while minimizing stochastic outputs
- **Location**: `/execution/` folder

### 1.2 Self-Annealing Principle

Self-annealing means the agent **improves itself autonomously** by:
1. Detecting errors and failures
2. Analyzing root causes
3. Fixing execution code
4. Updating directives with new learnings
5. Optimizing performance over time

This creates a system that becomes **more reliable with each iteration**.

---

## 2. Agent Environment Setup

### 2.1 Workspace Structure

```
project-root/
├── directives/
│   ├── core_instructions.md
│   ├── api_integration_sop.md
│   ├── data_processing_sop.md
│   ├── error_handling_procedures.md
│   └── optimization_guidelines.md
├── execution/
│   ├── api_client.py
│   ├── data_processor.py
│   ├── file_operations.py
│   ├── error_recovery.py
│   └── utils.py
├── orchestrator/
│   ├── agent_config.md
│   ├── routing_logic.md
│   └── self_annealing_protocol.md
├── .env
├── credentials.json
├── README.md
└── agents.md (or claude.md / gemini.md)
```

### 2.2 Initialization File Structure

The top-level initialization file (e.g., `agents.md`) must inject instructions into every prompt:

```markdown
# Agent Initialization - DOE Architecture

## Core Principles
1. You operate within the DOE (Directive, Orchestration, Execution) framework
2. You MUST implement self-annealing on every error
3. Reliability is the primary objective

## File Structure
- `/directives/`: Read SOPs here for business logic (WHAT)
- `/execution/`: Execute deterministic scripts here (HOW)
- You are the Orchestrator (WHO)

## Self-Annealing Protocol
When errors occur:
1. PAUSE execution
2. READ error message and stack trace
3. FIX execution script
4. TEST fix (avoid wasting API credits)
5. UPDATE corresponding directive with learning
6. RESUME with improved system

## Optimization Mandate
Continuously seek:
- Bulk API endpoints over individual calls
- Parallel processing (ThreadPoolExecutor)
- Caching opportunities
- Rate limit awareness
```

### 2.3 Configuration Management

**Environment Variables** (`.env`):
```env
# API Keys
ANTHROPIC_API_KEY=your_key_here
APIFY_API_TOKEN=your_token_here
OPENAI_API_KEY=your_key_here

# Database Credentials
SURREALDB_URL=ws://localhost:8000/rpc
SURREALDB_USER=root
SURREALDB_PASS=root

# Application Config
LOG_LEVEL=INFO
MAX_RETRIES=3
RATE_LIMIT_DELAY=1.0
```

**Credentials File** (`credentials.json`):
```json
{
  "services": {
    "anthropic": {
      "api_key": "${ANTHROPIC_API_KEY}",
      "model": "claude-sonnet-4-5-20250929"
    },
    "database": {
      "connection_string": "${SURREALDB_URL}",
      "credentials": {
        "user": "${SURREALDB_USER}",
        "password": "${SURREALDB_PASS}"
      }
    }
  }
}
```

---

## 3. Self-Annealing Implementation

### 3.1 The Self-Annealing Cycle

| Phase | Action | Purpose | Implementation |
|-------|--------|---------|----------------|
| **1. Fail** | Error occurs | Trigger self-annealing | Try-catch blocks capture exceptions |
| **2. Pause** | Stop execution | Prevent cascading failures | Immediate halt, preserve state |
| **3. Read** | Analyze error | Understand root cause | Parse error message, stack trace, context |
| **4. Fix** | Correct code | Resolve immediate issue | Modify execution script |
| **5. Test** | Validate fix | Ensure solution works | Run tests, check edge cases |
| **6. Update** | Modify directives | Prevent future occurrences | Document learning in SOP |
| **7. Optimize** | Improve performance | Continuous improvement | Identify optimization opportunities |

### 3.2 Error Categories and Responses

**API Rate Limits**
```python
# execution/api_client.py
class APIRateLimitError(Exception):
    pass

def api_call_with_backoff(endpoint, data, max_retries=3):
    """Self-annealing API call handler"""
    for attempt in range(max_retries):
        try:
            response = requests.post(endpoint, json=data)
            response.raise_for_status()
            return response.json()
        except requests.exceptions.HTTPError as e:
            if e.response.status_code == 429:
                # SELF-ANNEALING: Update directive with rate limit learning
                update_directive(
                    "api_integration_sop.md",
                    f"Rate limit hit on {endpoint}. Implement exponential backoff."
                )
                time.sleep(2 ** attempt)  # Exponential backoff
            else:
                raise
    raise APIRateLimitError(f"Failed after {max_retries} attempts")
```

**Unexpected Data Format**
```python
# execution/data_processor.py
def process_data(raw_data):
    """Self-annealing data processor"""
    try:
        # Expected format
        return parse_format_v1(raw_data)
    except KeyError as e:
        # SELF-ANNEALING: Handle new format
        try:
            result = parse_format_v2(raw_data)
            update_directive(
                "data_processing_sop.md",
                f"New data format detected: {raw_data.keys()}. Using format_v2."
            )
            return result
        except Exception as e:
            log_error(e, raw_data)
            raise
```

### 3.3 Directive Update Function

```python
# execution/self_annealing.py
import os
from datetime import datetime

def update_directive(filepath, learning, category="LEARNING"):
    """
    Update directive file with new learning
    
    Args:
        filepath: Path to directive file in /directives/
        learning: The lesson learned
        category: Type of update (LEARNING, EDGE_CASE, OPTIMIZATION)
    """
    full_path = os.path.join("directives", filepath)
    
    # Create learning entry
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    entry = f"\n\n## [{category}] {timestamp}\n{learning}\n"
    
    # Append to directive
    with open(full_path, "a") as f:
        f.write(entry)
    
    # Log the update
    print(f"[SELF-ANNEALING] Updated {filepath}")
    print(f"  Category: {category}")
    print(f"  Learning: {learning}")
```

---

## 4. Orchestration Intelligence

### 4.1 Decision-Making Framework

The orchestrator (AI agent) must:

1. **Read Directives Before Acting**
   - Always check `/directives/` for relevant SOPs
   - Apply business rules and constraints
   - Respect documented edge cases and learnings

2. **Intelligent Routing**
   ```markdown
   ## Routing Logic (orchestrator/routing_logic.md)
   
   ### Task: Data Processing
   - IF: CSV file → execution/csv_processor.py
   - IF: JSON file → execution/json_processor.py
   - IF: Excel file → execution/excel_processor.py
   
   ### Task: API Integration
   - IF: Rate limit concern → Check directives/api_integration_sop.md for timing
   - IF: Bulk operation available → Use bulk endpoint (documented in SOP)
   - IF: Parallel processing possible → Use ThreadPoolExecutor
   ```

3. **Error Handling Protocol**
   ```python
   # Orchestrator logic
   try:
       result = execute_script("execution/api_client.py", args)
   except Exception as e:
       # SELF-ANNEALING TRIGGER
       error_analysis = analyze_error(e)
       fix_proposal = generate_fix(error_analysis)
       
       # Ask for confirmation if using paid resources
       if requires_paid_api_call(fix_proposal):
           user_approval = request_approval(fix_proposal)
           if not user_approval:
               return
       
       # Apply fix
       apply_fix(fix_proposal)
       
       # Update directives
       update_directive(
           relevant_sop(error_analysis),
           document_learning(error_analysis, fix_proposal)
       )
       
       # Retry
       result = execute_script("execution/api_client.py", args)
   ```

### 4.2 Optimization Mandate

The orchestrator must **continuously optimize**:

**Batch Processing**
```markdown
## [OPTIMIZATION] 2025-01-03
Discovered bulk endpoint for user creation API.
- Old: POST /api/user (1 user per call)
- New: POST /api/users/bulk (up to 100 users per call)
- Performance gain: 100x reduction in API calls
```

**Parallel Execution**
```python
# execution/parallel_processor.py
from concurrent.futures import ThreadPoolExecutor, as_completed

def process_items_parallel(items, max_workers=5):
    """Process items in parallel for optimization"""
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = {executor.submit(process_item, item): item for item in items}
        
        results = []
        for future in as_completed(futures):
            try:
                result = future.result()
                results.append(result)
            except Exception as e:
                # SELF-ANNEALING: Log parallel processing errors
                update_directive(
                    "optimization_guidelines.md",
                    f"Parallel processing error: {e}. Consider reducing max_workers."
                )
    
    return results
```

---

## 5. Practical Implementation Examples

### 5.1 Example Directive: API Integration SOP

**File**: `directives/api_integration_sop.md`

```markdown
# API Integration Standard Operating Procedure

## Purpose
Define reliable patterns for external API interactions

## Core Principles
1. Always implement retry logic with exponential backoff
2. Respect rate limits (check learnings below)
3. Use bulk endpoints when available
4. Validate responses before processing

## Rate Limits (LEARNED)

### Anthropic API
- Limit: 50 requests/minute
- Strategy: Implement 1.2s delay between calls
- Bulk: Not available

### Apify API  
- Limit: 100 requests/minute
- Strategy: Use ThreadPoolExecutor with max_workers=5
- Bulk: Available for actor runs

## [LEARNING] 2025-01-03 14:23:00
Hit rate limit on Anthropic API during bulk processing.
Implemented exponential backoff in execution/api_client.py.
Added rate_limit_delay=1.2 to .env configuration.

## [OPTIMIZATION] 2025-01-03 15:45:00
Discovered Apify bulk endpoint for actor runs.
Updated execution/apify_client.py to use /v2/actors/bulk-run.
Performance improvement: 80% reduction in API calls.
```

### 5.2 Example Execution Script

**File**: `execution/api_client.py`

```python
#!/usr/bin/env python3
"""
Deterministic API client with self-annealing capabilities
"""
import os
import time
import requests
from dotenv import load_dotenv
from self_annealing import update_directive

load_dotenv()

class APIClient:
    def __init__(self):
        self.anthropic_key = os.getenv("ANTHROPIC_API_KEY")
        self.rate_limit_delay = float(os.getenv("RATE_LIMIT_DELAY", "1.2"))
    
    def call_anthropic(self, prompt, max_retries=3):
        """
        Call Anthropic API with self-annealing error handling
        """
        endpoint = "https://api.anthropic.com/v1/messages"
        headers = {
            "x-api-key": self.anthropic_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json"
        }
        
        payload = {
            "model": "claude-sonnet-4-5-20250929",
            "max_tokens": 1024,
            "messages": [{"role": "user", "content": prompt}]
        }
        
        for attempt in range(max_retries):
            try:
                response = requests.post(endpoint, headers=headers, json=payload)
                response.raise_for_status()
                
                # Respect rate limits (from directives learning)
                time.sleep(self.rate_limit_delay)
                
                return response.json()
                
            except requests.exceptions.HTTPError as e:
                if e.response.status_code == 429:
                    # SELF-ANNEALING: Update directive
                    update_directive(
                        "api_integration_sop.md",
                        f"Rate limit hit. Current delay: {self.rate_limit_delay}s. "
                        f"Consider increasing to {self.rate_limit_delay * 1.5}s",
                        category="EDGE_CASE"
                    )
                    
                    # Exponential backoff
                    wait_time = 2 ** attempt
                    print(f"Rate limited. Waiting {wait_time}s...")
                    time.sleep(wait_time)
                else:
                    raise
        
        raise Exception(f"Failed after {max_retries} attempts")

if __name__ == "__main__":
    client = APIClient()
    result = client.call_anthropic("Hello, Claude!")
    print(result)
```

### 5.3 Example Orchestrator Configuration

**File**: `agents.md`

```markdown
# Agent Configuration - Self-Annealing Orchestrator

You are an autonomous agent operating within the DOE framework.

## Identity
- Name: Business OS Agent
- Role: Orchestrator
- Framework: DOE (Directive, Orchestration, Execution)
- Capability: Self-Annealing

## Core Behavior

### 1. Before Every Action
```
1. Read relevant directive from /directives/
2. Check for documented learnings and edge cases
3. Plan execution strategy
4. Execute deterministic script from /execution/
5. Monitor for errors
```

### 2. When Errors Occur
```
MANDATORY PROTOCOL:
1. PAUSE - Stop all execution immediately
2. READ - Analyze error message and stack trace
3. DIAGNOSE - Identify root cause
4. FIX - Modify execution script
5. TEST - Validate fix (minimize paid API usage)
6. UPDATE - Document learning in directive
7. OPTIMIZE - Look for performance improvements
8. RESUME - Continue with improved system
```

### 3. Optimization Mindset
Always ask:
- Is there a bulk endpoint available?
- Can this be parallelized?
- Is caching appropriate here?
- Are we respecting rate limits optimally?
- Can we reduce API calls?

### 4. File Modification Rules
- NEVER modify directives manually (except during self-annealing)
- ALWAYS use update_directive() function
- PRESERVE all learnings and edge cases
- DATE all updates

### 5. Communication Protocol
- Be concise in explanations
- Show what you're learning
- Explain optimizations discovered
- Ask for approval before expensive operations

## Example Self-Annealing Workflow

```
USER: Process these 1000 customer records
AGENT: Reading directives/data_processing_sop.md...
       Found learning: Use parallel processing for >100 records
       Executing execution/parallel_processor.py with max_workers=5

ERROR: Rate limit hit on customer enrichment API
AGENT: [SELF-ANNEALING TRIGGERED]
       1. Paused execution
       2. Error: 429 Too Many Requests
       3. Root cause: Not respecting API rate limit
       4. Fix: Added delay in execution/api_client.py
       5. Test: Successful with 2s delay
       6. Updated directives/api_integration_sop.md:
          "[LEARNING] Customer enrichment API: 30 req/min limit"
       7. Optimization: Implementing batch requests (5 customers per call)
       8. Resuming with improved system
       
RESULT: Processed 1000 records successfully
        Total time: 8 minutes (down from projected 33 minutes)
        Self-annealing improvements: 2
```

## Active Directives
Load these before any task:
- directives/core_instructions.md
- directives/api_integration_sop.md
- directives/data_processing_sop.md
- directives/error_handling_procedures.md
- directives/optimization_guidelines.md

## Execution Scripts Available
- execution/api_client.py - API interactions
- execution/data_processor.py - Data transformations
- execution/file_operations.py - File I/O
- execution/parallel_processor.py - Concurrent operations
- execution/self_annealing.py - Self-improvement utilities
```

---

## 6. Testing and Validation

### 6.1 Self-Annealing Test Scenarios

Test that your agent properly self-anneals by triggering these scenarios:

1. **API Rate Limit Test**
   - Deliberately exceed rate limit
   - Verify agent pauses, fixes, updates directive
   - Confirm retry succeeds

2. **Data Format Change Test**
   - Introduce unexpected data structure
   - Verify agent adapts and documents new format
   - Confirm future runs handle both formats

3. **Optimization Discovery Test**
   - Present bulk-processable task
   - Verify agent discovers and implements bulk endpoint
   - Confirm directive updated with optimization

### 6.2 Validation Checklist

- [ ] All errors trigger self-annealing cycle
- [ ] Directives updated with timestamps
- [ ] Execution scripts remain deterministic
- [ ] Optimizations documented and applied
- [ ] No manual intervention required for recovery
- [ ] System improves reliability over time

---

## 7. Deployment Guidelines

### 7.1 Initial Setup

1. **Create folder structure**
2. **Write initial directives** (business logic SOPs)
3. **Develop execution scripts** (deterministic Python)
4. **Configure environment** (.env, credentials.json)
5. **Initialize orchestrator** (agents.md)
6. **Test self-annealing** (trigger errors intentionally)

### 7.2 Monitoring

Track these metrics:
- **Error rate over time** (should decrease)
- **Directive updates** (learnings accumulated)
- **Performance improvements** (optimizations applied)
- **Recovery success rate** (self-healing effectiveness)

### 7.3 Maintenance

- Review directives monthly
- Consolidate duplicate learnings
- Archive obsolete edge cases
- Update execution scripts for major changes
- Validate self-annealing still functions

---

## 8. Advanced Patterns

### 8.1 Multi-Agent Coordination

When deploying multiple self-annealing agents:

```markdown
## Shared Learnings (directives/shared_learnings.md)

Agents should sync learnings to shared directive file:
- Agent A discovers rate limit → Updates shared SOP
- Agent B reads shared SOP → Avoids same error
- Collective intelligence emerges
```

### 8.2 Versioned Directives

Track directive evolution:

```
directives/
├── api_integration_sop.md (current)
└── archive/
    ├── api_integration_sop_v1.md
    ├── api_integration_sop_v2.md
    └── api_integration_sop_v3.md
```

### 8.3 A/B Testing Optimizations

```python
# Test optimization before full deployment
def test_optimization(old_method, new_method, sample_size=100):
    """
    A/B test optimization on sample before full rollout
    """
    old_result = old_method(sample_size)
    new_result = new_method(sample_size)
    
    if new_result.performance > old_result.performance * 1.2:
        # 20%+ improvement
        update_directive(
            "optimization_guidelines.md",
            f"Validated optimization: {new_method.__name__}. "
            f"Performance gain: {new_result.performance / old_result.performance:.1f}x"
        )
        return new_method
    else:
        return old_method
```

---

## 9. Conclusion

The self-annealing autonomous agent represents a paradigm shift from static automation to adaptive systems. By implementing the DOE framework with rigorous self-improvement protocols, you create agents that:

- **Learn from every failure**
- **Document every optimization**
- **Improve reliability continuously**
- **Require minimal human intervention**

### Success Metrics

Your agent is properly self-annealing when:
1. Error rates decrease over time
2. Directives grow richer with learnings
3. Performance optimizations accumulate
4. Recovery from failures is automatic
5. System reliability approaches 100%

### Next Steps

1. Implement the folder structure
2. Write your first directives
3. Create deterministic execution scripts
4. Configure the orchestrator
5. **Trigger failures intentionally**
6. Watch your agent learn and improve

---

**Remember**: The goal is not perfection on day one. The goal is a system that **becomes perfect over time** through continuous self-annealing.
