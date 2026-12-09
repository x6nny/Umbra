//! Umbra's Luau snippets (from the Electron app). The editor has no tabstops, so a snippet
//! expands to plain text with its placeholders filled in, and the cursor goes where `$0` was.

pub struct Snippet {
    pub label: &'static str,
    pub body: &'static str,
    pub doc: &'static str,
}

const fn s(label: &'static str, body: &'static str, doc: &'static str) -> Snippet {
    Snippet { label, body, doc }
}

pub const SNIPPETS: &[Snippet] = &[
    s("local", "local ${1:name} = ${0}", "Local variable"),
    s("function", "function ${1:name}(${2})\n\t$0\nend", "Function"),
    s("lfunction", "local function ${1:name}(${2})\n\t$0\nend", "Local function"),
    s("method", "function ${1:Class}:${2:Method}(${3})\n\t$0\nend", "Method"),
    s("if", "if ${1:condition} then\n\t$0\nend", "If statement"),
    s("ifelse", "if ${1:condition} then\n\t$2\nelse\n\t$0\nend", "If / else"),
    s("elseif", "elseif ${1:condition} then\n\t$0", "Elseif"),
    s("fori", "for ${1:i} = ${2:1}, ${3:10} do\n\t$0\nend", "Numeric for loop"),
    s("forp", "for ${1:key}, ${2:value} in pairs(${3:t}) do\n\t$0\nend", "pairs loop"),
    s("fori-pairs", "for ${1:i}, ${2:v} in ipairs(${3:t}) do\n\t$0\nend", "ipairs loop"),
    s("for", "for ${1:_}, ${2:v} in ${3:t} do\n\t$0\nend", "Generalized iteration"),
    s("while", "while ${1:true} do\n\t$0\nend", "While loop"),
    s("repeat", "repeat\n\t$0\nuntil ${1:condition}", "Repeat until"),
    s("do", "do\n\t$0\nend", "Do block"),
    s("pcall", "local ${1:success}, ${2:result} = pcall(function()\n\t$0\nend)", "Protected call"),
    s("service", "local ${1:Players} = game:GetService(\"${1:Players}\")", "Get a service"),
    s(
        "services",
        "local Players = game:GetService(\"Players\")\nlocal ReplicatedStorage = game:GetService(\"ReplicatedStorage\")\nlocal RunService = game:GetService(\"RunService\")\n$0",
        "Common services",
    ),
    s("connect", "${1:signal}:Connect(function(${2})\n\t$0\nend)", "Connect to an event"),
    s("once", "${1:signal}:Once(function(${2})\n\t$0\nend)", "Connect once"),
    s("playeradded", "Players.PlayerAdded:Connect(function(player)\n\t$0\nend)", "Player joined"),
    s(
        "characteradded",
        "player.CharacterAdded:Connect(function(character)\n\tlocal humanoid = character:WaitForChild(\"Humanoid\")\n\t$0\nend)",
        "Character spawned",
    ),
    s(
        "touched",
        "${1:part}.Touched:Connect(function(hit)\n\tlocal humanoid = hit.Parent and hit.Parent:FindFirstChildOfClass(\"Humanoid\")\n\tif humanoid then\n\t\t$0\n\tend\nend)",
        "Touched handler",
    ),
    s("onserverevent", "${1:remote}.OnServerEvent:Connect(function(player, ${2:...})\n\t$0\nend)", "RemoteEvent server handler"),
    s("onclientevent", "${1:remote}.OnClientEvent:Connect(function(${2:...})\n\t$0\nend)", "RemoteEvent client handler"),
    s("module", "local ${1:Module} = {}\n\n$0\n\nreturn ${1:Module}", "ModuleScript template"),
    s(
        "class",
        "local ${1:Class} = {}\n${1:Class}.__index = ${1:Class}\n\nexport type ${1:Class} = typeof(setmetatable({} :: {\n\t${2:value}: ${3:number},\n}, ${1:Class}))\n\nfunction ${1:Class}.new(${2:value}: ${3:number}): ${1:Class}\n\tlocal self = setmetatable({}, ${1:Class})\n\tself.${2:value} = ${2:value}\n\treturn self\nend\n\nfunction ${1:Class}:Destroy()\n\t$0\nend\n\nreturn ${1:Class}",
        "Typed OOP class (metatables)",
    ),
    s("typedef", "type ${1:Name} = {\n\t${2:field}: ${3:string},\n}", "Type alias"),
    s(
        "tween",
        "local tween = TweenService:Create(${1:instance}, TweenInfo.new(${2:1}, Enum.EasingStyle.${3:Quad}, Enum.EasingDirection.${4:Out}), {\n\t${5:Transparency} = ${6:1},\n})\ntween:Play()",
        "Create and play a tween",
    ),
    s("spawn", "task.spawn(function()\n\t$0\nend)", "task.spawn"),
    s("delay", "task.delay(${1:1}, function()\n\t$0\nend)", "task.delay"),
    s("heartbeat", "RunService.Heartbeat:Connect(function(dt)\n\t$0\nend)", "Per-frame loop"),
    s(
        "raycast",
        "local params = RaycastParams.new()\nparams.FilterType = Enum.RaycastFilterType.Exclude\nparams.FilterDescendantsInstances = { ${1:character} }\nlocal result = workspace:Raycast(${2:origin}, ${3:direction}, params)\nif result then\n\t$0\nend",
        "Raycast with params",
    ),
    s(
        "debounce",
        "local debounce = false\n${1:part}.Touched:Connect(function(hit)\n\tif debounce then return end\n\tdebounce = true\n\t$0\n\ttask.wait(${2:1})\n\tdebounce = false\nend)",
        "Debounced handler",
    ),
    s(
        "datastore",
        "local DataStoreService = game:GetService(\"DataStoreService\")\nlocal store = DataStoreService:GetDataStore(\"${1:PlayerData}\")\n\nlocal function load(player: Player)\n\tlocal success, data = pcall(function()\n\t\treturn store:GetAsync(tostring(player.UserId))\n\tend)\n\tif success then\n\t\treturn data\n\tend\n\twarn(\"Failed to load data for\", player.Name, data)\n\treturn nil\nend\n\nlocal function save(player: Player, data)\n\tlocal success, err = pcall(function()\n\t\tstore:SetAsync(tostring(player.UserId), data)\n\tend)\n\tif not success then\n\t\twarn(\"Failed to save data for\", player.Name, err)\n\tend\nend$0",
        "DataStore load/save",
    ),
    s(
        "leaderstats",
        "Players.PlayerAdded:Connect(function(player)\n\tlocal leaderstats = Instance.new(\"Folder\")\n\tleaderstats.Name = \"leaderstats\"\n\tleaderstats.Parent = player\n\n\tlocal ${1:Coins} = Instance.new(\"IntValue\")\n\t${1:Coins}.Name = \"${1:Coins}\"\n\t${1:Coins}.Value = ${2:0}\n\t${1:Coins}.Parent = leaderstats\nend)",
        "Leaderstats setup",
    ),
    s(
        "instance",
        "local ${1:part} = Instance.new(\"${2:Part}\")\n${1:part}.Name = \"${3:$2}\"\n$0\n${1:part}.Parent = ${4:workspace}",
        "Create an Instance",
    ),
    s("region", "--#region ${1:Name}\n$0\n--#endregion", "Foldable region"),
    s("strict", "--!strict", "Enable strict type checking"),
    s("nonstrict", "--!nonstrict", "Non-strict type checking"),
    s("native", "--!native", "Native code generation"),
];

/// Expands a snippet body: placeholders become their defaults (a placeholder used again
/// repeats its value), `\t` becomes `unit`, and lines after the first get `indent`.
/// Returns the text and the byte offset where the cursor should go.
pub fn expand(body: &str, indent: &str, unit: &str) -> (String, usize) {
    // Pass 1: placeholder defaults.
    let chars: Vec<char> = body.chars().collect();
    let mut defaults: std::collections::HashMap<u32, String> = Default::default();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' && chars.get(i + 1) == Some(&'{') {
            let mut j = i + 2;
            let mut n = String::new();
            while j < chars.len() && chars[j].is_ascii_digit() {
                n.push(chars[j]);
                j += 1;
            }
            if chars.get(j) == Some(&':') {
                let start = j + 1;
                let mut depth = 0;
                let mut k = start;
                while k < chars.len() {
                    match chars[k] {
                        '{' => depth += 1,
                        '}' if depth == 0 => break,
                        '}' => depth -= 1,
                        _ => {}
                    }
                    k += 1;
                }
                let n: u32 = n.parse().unwrap_or(0);
                defaults.entry(n).or_insert_with(|| chars[start..k].iter().collect());
                i = k;
            }
        }
        i += 1;
    }
    // Pass 2: produce text.
    fn resolve(s: &str, defaults: &std::collections::HashMap<u32, String>, out: &mut String, caret: &mut Option<usize>, depth: usize) {
        let chars: Vec<char> = s.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if c == '$' && depth < 4 {
                if chars.get(i + 1) == Some(&'{') {
                    let mut j = i + 2;
                    let mut n = String::new();
                    while j < chars.len() && chars[j].is_ascii_digit() {
                        n.push(chars[j]);
                        j += 1;
                    }
                    let mut k = j;
                    let mut d = 0;
                    while k < chars.len() {
                        match chars[k] {
                            '{' => d += 1,
                            '}' if d == 0 => break,
                            '}' => d -= 1,
                            _ => {}
                        }
                        k += 1;
                    }
                    let n: u32 = n.parse().unwrap_or(0);
                    if n == 0 {
                        caret.get_or_insert(out.len());
                    }
                    if let Some(v) = defaults.get(&n) {
                        resolve(v, defaults, out, caret, depth + 1);
                    }
                    i = k + 1;
                    continue;
                }
                if chars.get(i + 1).is_some_and(|c| c.is_ascii_digit()) {
                    let mut j = i + 1;
                    let mut n = String::new();
                    while j < chars.len() && chars[j].is_ascii_digit() {
                        n.push(chars[j]);
                        j += 1;
                    }
                    let n: u32 = n.parse().unwrap_or(0);
                    if n == 0 {
                        caret.get_or_insert(out.len());
                    } else if let Some(v) = defaults.get(&n) {
                        resolve(v, defaults, out, caret, depth + 1);
                    }
                    i = j;
                    continue;
                }
            }
            out.push(c);
            i += 1;
        }
    }
    let mut flat = String::new();
    let mut caret = None;
    resolve(body, &defaults, &mut flat, &mut caret, 0);
    let caret = caret.unwrap_or(flat.len());
    // Indentation: adjust the caret as text grows.
    let mut out = String::new();
    let mut new_caret = None;
    for (i, ch) in flat.char_indices() {
        if i == caret {
            new_caret = Some(out.len());
        }
        match ch {
            '\t' => out.push_str(unit),
            '\n' => {
                out.push('\n');
                out.push_str(indent);
            }
            c => out.push(c),
        }
    }
    let caret = new_caret.unwrap_or(out.len());
    (out, caret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands() {
        let (t, c) = expand("if ${1:condition} then\n\t$0\nend", "  ", "    ");
        assert_eq!(t, "if condition then\n      \n  end");
        assert_eq!(&t[..c], "if condition then\n      ");
        let (t, _) = expand("local ${1:Players} = game:GetService(\"${1:Players}\")", "", "\t");
        assert_eq!(t, "local Players = game:GetService(\"Players\")");
        let (t, _) = expand("${1:part}.Name = \"${3:$2}\"", "", "\t");
        assert_eq!(t, "part.Name = \"\"");
        let (t, _) = expand("local ${1:part} = Instance.new(\"${2:Part}\")\n${1:part}.Name = \"${3:$2}\"", "", "\t");
        assert!(t.ends_with("part.Name = \"Part\""));
        let (t, c) = expand("--!strict", "", "\t");
        assert_eq!(c, t.len());
        for s in SNIPPETS {
            let (t, c) = expand(s.body, "", "    ");
            assert!(!t.contains('$'), "{}", s.label);
            assert!(c <= t.len());
        }
    }
}
