/*
 * Compact Roblox / Luau API reference used for completions, hover and signature help.
 * Entry DSL:  "<kind> <name><signature> | <doc>"
 *   kind: fn (library/static function), prop (property/constant), method (called with :), event (signal)
 */
(function (root) {
  'use strict';

  const RAW = {
    globals: [
      'fn print(...: any) | Prints all arguments to the Output window.',
      'fn warn(...: any) | Prints a yellow warning to the Output window.',
      'fn error(message: any, level: number?) | Throws an error and stops the current thread.',
      'fn assert(value: T, message: string?) -> T | Errors with message if value is false or nil; otherwise returns value.',
      'fn pcall(f: function, ...: any) -> (boolean, ...any) | Calls f in protected mode. Returns success followed by results or the error.',
      'fn xpcall(f: function, handler: (err: any) -> any, ...: any) -> (boolean, ...any) | Like pcall but calls handler on error.',
      'fn require(module: ModuleScript | number) -> any | Runs a ModuleScript once and returns what it returned.',
      'fn select(index: number | "#", ...: any) -> ...any | Returns arguments after index, or the count when index is "#".',
      'fn type(value: any) -> string | Returns the basic Luau type name of value.',
      'fn typeof(value: any) -> string | Returns the type of value, including Roblox types like "Instance" or "Vector3".',
      'fn tostring(value: any) -> string | Converts value to a string.',
      'fn tonumber(value: any, base: number?) -> number? | Converts value to a number, or nil if it cannot.',
      'fn pairs(t: {[K]: V}) -> iterator | Iterates over every key/value pair in a table.',
      'fn ipairs(t: {V}) -> iterator | Iterates over the array part of a table in order.',
      'fn next(t: table, index: any?) -> (any, any) | Returns the next key/value pair of the table.',
      'fn rawget(t: table, index: any) -> any | Gets a value without invoking metamethods.',
      'fn rawset(t: table, index: any, value: any) -> table | Sets a value without invoking metamethods.',
      'fn rawequal(a: any, b: any) -> boolean | Compares without invoking metamethods.',
      'fn rawlen(t: table | string) -> number | Length without invoking metamethods.',
      'fn setmetatable(t: table, mt: table?) -> table | Sets the metatable of a table.',
      'fn getmetatable(t: any) -> table? | Returns the metatable of a value.',
      'fn unpack(t: {any}, i: number?, j: number?) -> ...any | Returns the elements of an array. Prefer table.unpack.',
      'fn tick() -> number | Seconds since the Unix epoch (local). Prefer os.clock or workspace:GetServerTimeNow.',
      'fn time() -> number | Seconds since the game started running.',
      'fn wait(seconds: number?) -> (number, number) | Deprecated: use task.wait.',
      'fn delay(seconds: number, callback: function) | Deprecated: use task.delay.',
      'fn spawn(callback: function) | Deprecated: use task.spawn.',
      'fn elapsedTime() -> number | Seconds since Roblox started.',
      'fn gcinfo() -> number | Memory in use by Luau, in kilobytes.',
      'fn collectgarbage(option: "count") -> number | Returns memory in use, in kilobytes.',
      'fn newproxy(addMetatable: boolean?) -> userdata | Creates an empty userdata.',
      'fn settings() -> GlobalSettings | Returns the GlobalSettings object.',
      'fn UserSettings() -> UserSettings | Returns the UserSettings object.',
      'fn version() -> string | Returns the Roblox version string.',
      'prop game: DataModel | The root of the game hierarchy (DataModel).',
      'prop workspace: Workspace | The Workspace service.',
      'prop Workspace: Workspace | The Workspace service (prefer lowercase `workspace`).',
      'prop script: LuaSourceContainer | The script that is currently running.',
      'prop plugin: Plugin | The Plugin object (plugins only).',
      'prop shared: table | A table shared between all scripts of the same context.',
      'prop _G: table | The global table shared between scripts of the same context.',
      'prop _VERSION: string | The Luau version string.',
      'prop Enum: Enums | All Roblox enums, e.g. Enum.KeyCode.E.',
      'prop self: any | The object a method was called on.'
    ],

    libs: {
      math: [
        'fn abs(x: number) -> number | Absolute value of x.',
        'fn ceil(x: number) -> number | Rounds up.',
        'fn floor(x: number) -> number | Rounds down.',
        'fn round(x: number) -> number | Rounds to the nearest integer (halves away from zero).',
        'fn clamp(x: number, min: number, max: number) -> number | Returns x clamped between min and max.',
        'fn min(x: number, ...: number) -> number | Smallest of the arguments.',
        'fn max(x: number, ...: number) -> number | Largest of the arguments.',
        'fn sqrt(x: number) -> number | Square root.',
        'fn pow(x: number, y: number) -> number | x raised to the power y.',
        'fn exp(x: number) -> number | e raised to x.',
        'fn log(x: number, base: number?) -> number | Logarithm of x (natural log by default).',
        'fn log10(x: number) -> number | Base-10 logarithm.',
        'fn sin(x: number) -> number | Sine (radians).',
        'fn cos(x: number) -> number | Cosine (radians).',
        'fn tan(x: number) -> number | Tangent (radians).',
        'fn asin(x: number) -> number | Arc sine.',
        'fn acos(x: number) -> number | Arc cosine.',
        'fn atan(x: number) -> number | Arc tangent.',
        'fn atan2(y: number, x: number) -> number | Arc tangent of y/x using signs to find the quadrant.',
        'fn rad(degrees: number) -> number | Converts degrees to radians.',
        'fn deg(radians: number) -> number | Converts radians to degrees.',
        'fn random(m: number?, n: number?) -> number | Random number; integer in [m, n] when arguments are given.',
        'fn randomseed(seed: number) | Seeds math.random.',
        'fn sign(x: number) -> number | -1, 0 or 1.',
        'fn noise(x: number, y: number?, z: number?) -> number | Perlin noise value between about -1 and 1.',
        'fn fmod(x: number, y: number) -> number | Remainder of x / y rounded toward zero.',
        'fn modf(x: number) -> (number, number) | Integer and fractional parts of x.',
        'fn frexp(x: number) -> (number, number) | Mantissa and exponent.',
        'fn ldexp(m: number, e: number) -> number | m * 2^e.',
        'fn lerp(a: number, b: number, t: number) -> number | Linear interpolation between a and b.',
        'fn map(x: number, inmin: number, inmax: number, outmin: number, outmax: number) -> number | Maps x from one range to another.',
        'fn isnan(x: number) -> boolean | True if x is NaN.',
        'fn isinf(x: number) -> boolean | True if x is infinite.',
        'fn isfinite(x: number) -> boolean | True if x is finite.',
        'prop pi: number | 3.14159265358979...',
        'prop huge: number | Positive infinity.'
      ],
      string: [
        'fn len(s: string) -> number | Length of the string in bytes.',
        'fn sub(s: string, i: number, j: number?) -> string | Substring from i to j.',
        'fn upper(s: string) -> string | Uppercase copy.',
        'fn lower(s: string) -> string | Lowercase copy.',
        'fn rep(s: string, n: number, sep: string?) -> string | Repeats s n times.',
        'fn reverse(s: string) -> string | Reversed copy.',
        'fn format(fmt: string, ...: any) -> string | Formats values like C printf (%d, %s, %.2f, %q ...).',
        'fn find(s: string, pattern: string, init: number?, plain: boolean?) -> (number?, number?, ...string) | Finds the first match of pattern.',
        'fn match(s: string, pattern: string, init: number?) -> ...string? | Returns captures of the first match.',
        'fn gmatch(s: string, pattern: string) -> iterator | Iterates over all matches.',
        'fn gsub(s: string, pattern: string, repl: string | table | function, n: number?) -> (string, number) | Replaces matches.',
        'fn split(s: string, separator: string?) -> {string} | Splits a string by a separator (default ",").',
        'fn byte(s: string, i: number?, j: number?) -> ...number | Character codes.',
        'fn char(...: number) -> string | String from character codes.',
        'fn pack(fmt: string, ...: any) -> string | Packs values into a binary string.',
        'fn unpack(fmt: string, s: string, pos: number?) -> ...any | Unpacks a binary string.',
        'fn packsize(fmt: string) -> number | Size of a pack format.'
      ],
      table: [
        'fn insert(t: {V}, pos: number?, value: V) | Inserts value at pos (or at the end).',
        'fn remove(t: {V}, pos: number?) -> V? | Removes and returns the element at pos (or the last).',
        'fn find(t: {V}, value: V, init: number?) -> number? | Index of value in the array part.',
        'fn sort(t: {V}, comp: ((a: V, b: V) -> boolean)?) | Sorts the array in place.',
        'fn concat(t: {string | number}, sep: string?, i: number?, j: number?) -> string | Joins array items into a string.',
        'fn unpack(t: {V}, i: number?, j: number?) -> ...V | Returns the elements of the array.',
        'fn pack(...: any) -> {n: number, ...any} | Packs arguments into a table with field n.',
        'fn create(count: number, value: V?) -> {V} | Creates an array pre-filled with value.',
        'fn clear(t: table) | Removes every element from the table.',
        'fn clone(t: T) -> T | Shallow copy of the table.',
        'fn freeze(t: T) -> T | Makes the table read-only.',
        'fn isfrozen(t: table) -> boolean | True if the table is frozen.',
        'fn move(a1: table, f: number, e: number, t: number, a2: table?) -> table | Copies elements between tables.',
        'fn maxn(t: table) -> number | Largest positive numeric index.',
        'fn getn(t: table) -> number | Deprecated: use #t.',
        'fn foreach(t: table, f: function) | Deprecated.',
        'fn foreachi(t: table, f: function) | Deprecated.'
      ],
      task: [
        'fn wait(duration: number?) -> number | Yields for duration seconds (next Heartbeat when omitted) and returns time elapsed.',
        'fn spawn(f: function | thread, ...: any) -> thread | Runs f immediately in a new thread.',
        'fn defer(f: function | thread, ...: any) -> thread | Runs f at the end of the current resumption cycle.',
        'fn delay(duration: number, f: function | thread, ...: any) -> thread | Runs f after duration seconds.',
        'fn cancel(thread: thread) | Cancels a thread created by task.spawn/defer/delay.',
        'fn synchronize() | Switches to serial execution (Parallel Luau).',
        'fn desynchronize() | Switches to parallel execution (Parallel Luau).'
      ],
      coroutine: [
        'fn create(f: function) -> thread | Creates a new coroutine.',
        'fn resume(co: thread, ...: any) -> (boolean, ...any) | Starts or resumes a coroutine.',
        'fn yield(...: any) -> ...any | Suspends the running coroutine.',
        'fn wrap(f: function) -> function | Creates a coroutine and returns a function that resumes it.',
        'fn status(co: thread) -> string | "running", "suspended", "normal" or "dead".',
        'fn running() -> thread | The running coroutine.',
        'fn isyieldable() -> boolean | True if the running coroutine can yield.',
        'fn close(co: thread) -> (boolean, any?) | Closes a suspended or dead coroutine.'
      ],
      os: [
        'fn time(t: table?) -> number | Unix timestamp in seconds (UTC).',
        'fn clock() -> number | High-precision CPU time in seconds; good for benchmarking.',
        'fn date(format: string?, time: number?) -> string | table | Formats a date ("*t" or "!*t" returns a table).',
        'fn difftime(t2: number, t1: number) -> number | Seconds between t1 and t2.'
      ],
      debug: [
        'fn traceback(message: string?, level: number?) -> string | Returns a stack traceback.',
        'fn info(level: number | function, options: string) -> ...any | Information about a stack level or function.',
        'fn profilebegin(label: string) | Starts a MicroProfiler label.',
        'fn profileend() | Ends the most recent MicroProfiler label.',
        'fn setmemorycategory(tag: string) -> string | Sets the memory category for the thread.',
        'fn resetmemorycategory() | Resets the memory category.'
      ],
      utf8: [
        'fn char(...: number) -> string | UTF-8 string from codepoints.',
        'fn codepoint(s: string, i: number?, j: number?) -> ...number | Codepoints of characters.',
        'fn len(s: string, i: number?, j: number?) -> number? | Number of UTF-8 characters.',
        'fn offset(s: string, n: number, i: number?) -> number? | Byte position of the n-th character.',
        'fn codes(s: string) -> iterator | Iterates over codepoints.',
        'fn graphemes(s: string, i: number?, j: number?) -> iterator | Iterates over grapheme clusters.',
        'fn nfcnormalize(s: string) -> string | NFC normalization.',
        'fn nfdnormalize(s: string) -> string | NFD normalization.',
        'prop charpattern: string | Pattern matching one UTF-8 character.'
      ],
      bit32: [
        'fn band(...: number) -> number | Bitwise AND.', 'fn bor(...: number) -> number | Bitwise OR.',
        'fn bxor(...: number) -> number | Bitwise XOR.', 'fn bnot(x: number) -> number | Bitwise NOT.',
        'fn lshift(x: number, disp: number) -> number | Left shift.', 'fn rshift(x: number, disp: number) -> number | Logical right shift.',
        'fn arshift(x: number, disp: number) -> number | Arithmetic right shift.', 'fn btest(...: number) -> boolean | True if AND of arguments is non-zero.',
        'fn extract(n: number, field: number, width: number?) -> number | Extracts bits.', 'fn replace(n: number, v: number, field: number, width: number?) -> number | Replaces bits.',
        'fn countlz(n: number) -> number | Count leading zeros.', 'fn countrz(n: number) -> number | Count trailing zeros.',
        'fn lrotate(x: number, disp: number) -> number | Left rotate.', 'fn rrotate(x: number, disp: number) -> number | Right rotate.',
        'fn byteswap(n: number) -> number | Swaps byte order.'
      ],
      buffer: [
        'fn create(size: number) -> buffer | Creates a zero-filled buffer.',
        'fn fromstring(s: string) -> buffer | Buffer from a string.',
        'fn tostring(b: buffer) -> string | String from a buffer.',
        'fn len(b: buffer) -> number | Size in bytes.',
        'fn copy(target: buffer, targetOffset: number, source: buffer, sourceOffset: number?, count: number?) | Copies bytes.',
        'fn fill(b: buffer, offset: number, value: number, count: number?) | Fills bytes.',
        'fn readu8(b: buffer, offset: number) -> number | Reads an unsigned 8-bit integer.',
        'fn readi32(b: buffer, offset: number) -> number | Reads a signed 32-bit integer.',
        'fn readf32(b: buffer, offset: number) -> number | Reads a 32-bit float.',
        'fn readf64(b: buffer, offset: number) -> number | Reads a 64-bit float.',
        'fn writeu8(b: buffer, offset: number, value: number) | Writes an unsigned 8-bit integer.',
        'fn writei32(b: buffer, offset: number, value: number) | Writes a signed 32-bit integer.',
        'fn writef32(b: buffer, offset: number, value: number) | Writes a 32-bit float.',
        'fn writef64(b: buffer, offset: number, value: number) | Writes a 64-bit float.',
        'fn readstring(b: buffer, offset: number, count: number) -> string | Reads a string.',
        'fn writestring(b: buffer, offset: number, value: string, count: number?) | Writes a string.'
      ]
    },

    datatypes: {
      Vector3: [
        'fn new(x: number?, y: number?, z: number?) -> Vector3 | Creates a Vector3.',
        'fn FromNormalId(normal: Enum.NormalId) -> Vector3 | Vector3 for a face direction.',
        'fn FromAxis(axis: Enum.Axis) -> Vector3 | Vector3 for an axis.',
        'prop zero: Vector3 | (0, 0, 0)', 'prop one: Vector3 | (1, 1, 1)',
        'prop xAxis: Vector3 | (1, 0, 0)', 'prop yAxis: Vector3 | (0, 1, 0)', 'prop zAxis: Vector3 | (0, 0, 1)'
      ],
      Vector2: [
        'fn new(x: number?, y: number?) -> Vector2 | Creates a Vector2.',
        'prop zero: Vector2 | (0, 0)', 'prop one: Vector2 | (1, 1)', 'prop xAxis: Vector2 | (1, 0)', 'prop yAxis: Vector2 | (0, 1)'
      ],
      CFrame: [
        'fn new(x: number?, y: number?, z: number?) -> CFrame | CFrame at a position (also new(pos), new(pos, lookAt) and 12-number forms).',
        'fn lookAt(at: Vector3, lookAt: Vector3, up: Vector3?) -> CFrame | CFrame at `at` facing `lookAt`.',
        'fn lookAlong(at: Vector3, direction: Vector3, up: Vector3?) -> CFrame | CFrame at `at` facing along direction.',
        'fn Angles(rx: number, ry: number, rz: number) -> CFrame | Rotation from angles in radians (XYZ order).',
        'fn fromEulerAnglesXYZ(rx: number, ry: number, rz: number) -> CFrame | Same as CFrame.Angles.',
        'fn fromEulerAnglesYXZ(rx: number, ry: number, rz: number) -> CFrame | Rotation in YXZ order.',
        'fn fromOrientation(rx: number, ry: number, rz: number) -> CFrame | Same as fromEulerAnglesYXZ.',
        'fn fromAxisAngle(axis: Vector3, angle: number) -> CFrame | Rotation around an axis.',
        'fn fromMatrix(pos: Vector3, vX: Vector3, vY: Vector3, vZ: Vector3?) -> CFrame | CFrame from basis vectors.',
        'prop identity: CFrame | The identity CFrame.'
      ],
      Color3: [
        'fn new(r: number?, g: number?, b: number?) -> Color3 | Color from 0-1 components.',
        'fn fromRGB(r: number, g: number, b: number) -> Color3 | Color from 0-255 components.',
        'fn fromHSV(h: number, s: number, v: number) -> Color3 | Color from hue, saturation, value (0-1).',
        'fn fromHex(hex: string) -> Color3 | Color from a hex string like "#FF8800".'
      ],
      UDim2: [
        'fn new(xScale: number, xOffset: number, yScale: number, yOffset: number) -> UDim2 | Creates a UDim2.',
        'fn fromScale(xScale: number, yScale: number) -> UDim2 | UDim2 from scale only.',
        'fn fromOffset(xOffset: number, yOffset: number) -> UDim2 | UDim2 from pixel offset only.'
      ],
      UDim: ['fn new(scale: number, offset: number) -> UDim | Creates a UDim.'],
      Instance: [
        'fn new(className: string, parent: Instance?) -> Instance | Creates a new Instance of the given class. Set Parent last for performance.',
        'fn fromExisting(instance: Instance) -> Instance | Creates a copy of an instance without descendants.'
      ],
      TweenInfo: ['fn new(time: number?, easingStyle: Enum.EasingStyle?, easingDirection: Enum.EasingDirection?, repeatCount: number?, reverses: boolean?, delayTime: number?) -> TweenInfo | Describes how a tween plays.'],
      BrickColor: [
        'fn new(name: string) -> BrickColor | BrickColor by name (or number / Color3).',
        'fn random() -> BrickColor | Random BrickColor.', 'fn palette(index: number) -> BrickColor | BrickColor from the palette.',
        'fn White() -> BrickColor | White', 'fn Black() -> BrickColor | Black', 'fn Red() -> BrickColor | Bright red',
        'fn Green() -> BrickColor | Dark green', 'fn Blue() -> BrickColor | Bright blue', 'fn Yellow() -> BrickColor | Bright yellow', 'fn Gray() -> BrickColor | Medium stone grey'
      ],
      ColorSequence: ['fn new(c0: Color3 | {ColorSequenceKeypoint}, c1: Color3?) -> ColorSequence | A gradient of colors.'],
      ColorSequenceKeypoint: ['fn new(time: number, color: Color3) -> ColorSequenceKeypoint | A keypoint in a ColorSequence.'],
      NumberSequence: ['fn new(n0: number | {NumberSequenceKeypoint}, n1: number?) -> NumberSequence | A sequence of numbers over time.'],
      NumberSequenceKeypoint: ['fn new(time: number, value: number, envelope: number?) -> NumberSequenceKeypoint | A keypoint in a NumberSequence.'],
      NumberRange: ['fn new(min: number, max: number?) -> NumberRange | A range of numbers.'],
      Ray: ['fn new(origin: Vector3, direction: Vector3) -> Ray | A half-line. Prefer workspace:Raycast.'],
      RaycastParams: ['fn new() -> RaycastParams | Parameters for workspace:Raycast (FilterType, FilterDescendantsInstances, ...).'],
      OverlapParams: ['fn new() -> OverlapParams | Parameters for spatial queries like GetPartBoundsInBox.'],
      Region3: ['fn new(min: Vector3, max: Vector3) -> Region3 | An axis-aligned box.'],
      Rect: ['fn new(minX: number, minY: number, maxX: number, maxY: number) -> Rect | A 2D rectangle.'],
      Random: ['fn new(seed: number?) -> Random | A pseudo-random generator (NextInteger, NextNumber, Shuffle).'],
      DateTime: [
        'fn now() -> DateTime | Current time.', 'fn fromUnixTimestamp(seconds: number) -> DateTime | From Unix seconds.',
        'fn fromUnixTimestampMillis(ms: number) -> DateTime | From Unix milliseconds.', 'fn fromIsoDate(iso: string) -> DateTime? | From an ISO 8601 string.',
        'fn fromUniversalTime(year: number?, month: number?, day: number?, hour: number?, minute: number?, second: number?, ms: number?) -> DateTime | From UTC components.',
        'fn fromLocalTime(year: number?, month: number?, day: number?, hour: number?, minute: number?, second: number?, ms: number?) -> DateTime | From local components.'
      ],
      PhysicalProperties: ['fn new(density: number, friction: number?, elasticity: number?, frictionWeight: number?, elasticityWeight: number?) -> PhysicalProperties | Custom physical properties.'],
      Font: [
        'fn new(family: string, weight: Enum.FontWeight?, style: Enum.FontStyle?) -> Font | Font from an asset id family.',
        'fn fromEnum(font: Enum.Font) -> Font | Font from an Enum.Font.', 'fn fromName(name: string, weight: Enum.FontWeight?, style: Enum.FontStyle?) -> Font | Font from a built-in family name.',
        'fn fromId(id: number, weight: Enum.FontWeight?, style: Enum.FontStyle?) -> Font | Font from an asset id.'
      ],
      SharedTable: ['fn new(t: table?) -> SharedTable | A table that can be shared between Actors.'],
      vector: [
        'fn create(x: number, y: number, z: number) -> vector | Creates a native vector.', 'fn magnitude(v: vector) -> number | Length.',
        'fn normalize(v: vector) -> vector | Unit vector.', 'fn cross(a: vector, b: vector) -> vector | Cross product.', 'fn dot(a: vector, b: vector) -> number | Dot product.'
      ]
    },

    instance: [
      'prop Name: string | The name of the instance.',
      'prop Parent: Instance? | The parent of the instance.',
      'prop ClassName: string | The class name (read-only).',
      'prop Archivable: boolean | Whether the instance can be cloned/saved.',
      'event Changed(property: string) | Fires when a property changes.',
      'event ChildAdded(child: Instance) | Fires when a child is added.',
      'event ChildRemoved(child: Instance) | Fires when a child is removed.',
      'event DescendantAdded(descendant: Instance) | Fires when a descendant is added.',
      'event DescendantRemoving(descendant: Instance) | Fires before a descendant is removed.',
      'event AncestryChanged(child: Instance, parent: Instance?) | Fires when the ancestry changes.',
      'event Destroying() | Fires right before the instance is destroyed.',
      'event AttributeChanged(attribute: string) | Fires when an attribute changes.',
      'method FindFirstChild(name: string, recursive: boolean?) -> Instance? | First child with the given name, or nil.',
      'method WaitForChild(name: string, timeout: number?) -> Instance | Yields until a child with the given name exists.',
      'method FindFirstChildOfClass(className: string) -> Instance? | First child whose ClassName equals className.',
      'method FindFirstChildWhichIsA(className: string, recursive: boolean?) -> Instance? | First child that IsA className.',
      'method FindFirstAncestor(name: string) -> Instance? | First ancestor with the given name.',
      'method FindFirstAncestorOfClass(className: string) -> Instance? | First ancestor with the given ClassName.',
      'method FindFirstAncestorWhichIsA(className: string) -> Instance? | First ancestor that IsA className.',
      'method FindFirstDescendant(name: string) -> Instance? | First descendant with the given name.',
      'method GetChildren() -> {Instance} | Array of children.',
      'method GetDescendants() -> {Instance} | Array of all descendants.',
      'method IsA(className: string) -> boolean | True if the instance is or inherits from className.',
      'method IsDescendantOf(ancestor: Instance) -> boolean | True if this is a descendant of ancestor.',
      'method IsAncestorOf(descendant: Instance) -> boolean | True if this is an ancestor of descendant.',
      'method Destroy() | Sets Parent to nil, locks it and disconnects connections.',
      'method Clone() -> Instance | Copy of the instance and its descendants.',
      'method ClearAllChildren() | Destroys all children.',
      'method GetFullName() -> string | Full path, e.g. "Workspace.Model.Part".',
      'method GetAttribute(name: string) -> any | Value of an attribute.',
      'method SetAttribute(name: string, value: any) | Sets an attribute.',
      'method GetAttributes() -> {[string]: any} | All attributes.',
      'method GetAttributeChangedSignal(name: string) -> RBXScriptSignal | Signal for a single attribute.',
      'method GetPropertyChangedSignal(property: string) -> RBXScriptSignal | Signal that fires when a property changes.',
      'method AddTag(tag: string) | Adds a CollectionService tag.',
      'method RemoveTag(tag: string) | Removes a CollectionService tag.',
      'method HasTag(tag: string) -> boolean | True if the instance has the tag.',
      'method GetTags() -> {string} | All tags on the instance.',
      'method GetActor() -> Actor? | The Actor ancestor, if any.'
    ],

    // Common properties/methods of frequently used classes (shown for unknown `.` / `:` receivers)
    common: [
      'prop Position: Vector3 | UDim2 | Position of a part or GUI object.',
      'prop Size: Vector3 | UDim2 | Size of a part or GUI object.',
      'prop CFrame: CFrame | Position and orientation of a part or camera.',
      'prop Orientation: Vector3 | Rotation in degrees.',
      'prop Anchored: boolean | Whether physics can move the part.',
      'prop CanCollide: boolean | Whether the part collides with others.',
      'prop CanTouch: boolean | Whether Touched events fire.',
      'prop CanQuery: boolean | Whether spatial queries see the part.',
      'prop Transparency: number | 0 (opaque) to 1 (invisible).',
      'prop Color: Color3 | Color of the part.',
      'prop BrickColor: BrickColor | BrickColor of the part.',
      'prop Material: Enum.Material | Material of the part.',
      'prop Massless: boolean | Whether the part adds mass to its assembly.',
      'prop AssemblyLinearVelocity: Vector3 | Linear velocity of the assembly.',
      'prop PrimaryPart: BasePart? | Primary part of a Model.',
      'prop Humanoid: Humanoid | (child) The character Humanoid.',
      'prop HumanoidRootPart: BasePart | (child) The character root part.',
      'prop Character: Model? | The Player\'s character model.',
      'prop UserId: number | The Player\'s user id.',
      'prop DisplayName: string | The Player\'s display name.',
      'prop Team: Team? | The Player\'s team.',
      'prop Health: number | Current health of a Humanoid.',
      'prop MaxHealth: number | Maximum health of a Humanoid.',
      'prop WalkSpeed: number | Humanoid walk speed (studs/s).',
      'prop JumpPower: number | Humanoid jump power.',
      'prop JumpHeight: number | Humanoid jump height.',
      'prop Value: any | Value of a ValueBase (IntValue, StringValue...).',
      'prop Text: string | Text of a TextLabel/TextButton/TextBox.',
      'prop TextColor3: Color3 | Text color.',
      'prop TextSize: number | Text size.',
      'prop BackgroundColor3: Color3 | GUI background color.',
      'prop BackgroundTransparency: number | GUI background transparency.',
      'prop Visible: boolean | Whether a GUI object is visible.',
      'prop Enabled: boolean | Whether the object is enabled.',
      'prop AnchorPoint: Vector2 | GUI anchor point.',
      'prop Image: string | Image asset id.',
      'prop SoundId: string | Sound asset id.',
      'prop Volume: number | Sound volume.',
      'prop AnimationId: string | Animation asset id.',
      'prop LookVector: Vector3 | Forward direction of a CFrame.',
      'prop RightVector: Vector3 | Right direction of a CFrame.',
      'prop UpVector: Vector3 | Up direction of a CFrame.',
      'prop Magnitude: number | Length of a vector.',
      'prop Unit: Vector3 | Normalized vector.',
      'prop X: number | X component.', 'prop Y: number | Y component.', 'prop Z: number | Z component.',
      'event Touched(otherPart: BasePart) | Fires when a part touches this part.',
      'event TouchEnded(otherPart: BasePart) | Fires when a part stops touching this part.',
      'event Died() | Fires when the Humanoid dies.',
      'event CharacterAdded(character: Model) | Fires when the Player\'s character spawns.',
      'event Activated() | Fires when a Tool or button is activated.',
      'event MouseButton1Click() | Fires when a GUI button is clicked.',
      'event OnServerEvent(player: Player, ...any) | RemoteEvent: fires on the server when a client calls FireServer.',
      'event OnClientEvent(...any) | RemoteEvent: fires on the client when the server fires it.',
      'event Event(...any) | BindableEvent: fires when Fire is called.',
      'event Triggered(player: Player) | ProximityPrompt: fires when triggered.',
      'event MouseClick(player: Player) | ClickDetector: fires when clicked.',
      'event Completed(playbackState: Enum.PlaybackState) | Tween: fires when the tween finishes.'
    ],

    commonMethods: [
      'method Connect(callback: function) -> RBXScriptConnection | Connects a function to the signal.',
      'method Once(callback: function) -> RBXScriptConnection | Connects a function that runs only once.',
      'method Wait() -> ...any | Yields until the signal fires.',
      'method ConnectParallel(callback: function) -> RBXScriptConnection | Connects a function that runs in parallel (Actors).',
      'method Disconnect() | Disconnects a connection.',
      'method FireServer(...: any) | RemoteEvent: send to the server (client only).',
      'method FireClient(player: Player, ...: any) | RemoteEvent: send to one client (server only).',
      'method FireAllClients(...: any) | RemoteEvent: send to every client (server only).',
      'method InvokeServer(...: any) -> ...any | RemoteFunction: call the server and wait for the result.',
      'method InvokeClient(player: Player, ...: any) -> ...any | RemoteFunction: call a client (avoid; can hang).',
      'method Fire(...: any) | BindableEvent: fire the event.',
      'method Invoke(...: any) -> ...any | BindableFunction: invoke it.',
      'method Play() | Play a Sound, Tween or AnimationTrack.',
      'method Stop() | Stop a Sound or AnimationTrack.',
      'method Pause() | Pause a Sound or Tween.',
      'method Cancel() | Cancel a Tween.',
      'method TakeDamage(amount: number) | Humanoid: damage unless protected by a ForceField.',
      'method MoveTo(location: Vector3, part: BasePart?) | Humanoid walks to a location / Model moves to a position.',
      'method LoadAnimation(animation: Animation) -> AnimationTrack | Animator: load an animation.',
      'method GetPivot() -> CFrame | Model/BasePart pivot CFrame.',
      'method PivotTo(targetCFrame: CFrame) | Moves a Model/BasePart so its pivot is at targetCFrame.',
      'method Kick(message: string?) | Player: disconnect from the game.',
      'method LoadCharacter() | Player: respawn the character.',
      'method GetMouse() -> PlayerMouse | Player: legacy mouse object.',
      'method ApplyImpulse(impulse: Vector3) | BasePart: apply an impulse to the assembly.',
      'method GetMass() -> number | BasePart: mass of the part.',
      'method GetTouchingParts() -> {BasePart} | BasePart: parts touching this part.',
      'method SetNetworkOwner(player: Player?) | BasePart: set the physics network owner.',
      'method Lerp(goal: T, alpha: number) -> T | Interpolates toward goal.',
      'method Inverse() -> CFrame | CFrame inverse.',
      'method ToWorldSpace(cf: CFrame) -> CFrame | Relative-to-world CFrame.',
      'method ToObjectSpace(cf: CFrame) -> CFrame | World-to-relative CFrame.',
      'method PointToWorldSpace(v: Vector3) -> Vector3 | Relative point to world.',
      'method PointToObjectSpace(v: Vector3) -> Vector3 | World point to relative.',
      'method Dot(other: Vector3) -> number | Dot product.',
      'method Cross(other: Vector3) -> Vector3 | Cross product.',
      'method NextInteger(min: number, max: number) -> number | Random: integer in [min, max].',
      'method NextNumber(min: number?, max: number?) -> number | Random: number in [min, max).'
    ],

    // Services: members shown after `Service.` / `Service:` (plus Instance members)
    services: {
      Players: ['prop LocalPlayer: Player | The local Player (client only).', 'prop MaxPlayers: number | Max players per server.',
        'event PlayerAdded(player: Player) | Fires when a player joins.', 'event PlayerRemoving(player: Player) | Fires when a player is leaving.',
        'method GetPlayers() -> {Player} | All players in the server.', 'method GetPlayerFromCharacter(character: Model) -> Player? | The player owning a character.',
        'method GetPlayerByUserId(userId: number) -> Player? | Player in this server with the user id.', 'method GetUserIdFromNameAsync(name: string) -> number | User id for a username (yields).',
        'method GetNameFromUserIdAsync(userId: number) -> string | Username for a user id (yields).', 'method GetUserThumbnailAsync(userId: number, type: Enum.ThumbnailType, size: Enum.ThumbnailSize) -> (string, boolean) | Avatar thumbnail URL.',
        'method GetHumanoidDescriptionFromUserId(userId: number) -> HumanoidDescription | Avatar description.', 'method BanAsync(config: table) | Ban users.'],
      RunService: ['event Heartbeat(deltaTime: number) | Fires every frame after physics.', 'event RenderStepped(deltaTime: number) | Fires every frame before rendering (client only).',
        'event Stepped(time: number, deltaTime: number) | Fires every frame before physics.', 'event PreRender(deltaTime: number) | Before rendering (client).',
        'event PreAnimation(deltaTime: number) | Before animation.', 'event PreSimulation(deltaTime: number) | Before physics.', 'event PostSimulation(deltaTime: number) | After physics.',
        'method IsServer() -> boolean | True on the server.', 'method IsClient() -> boolean | True on the client.', 'method IsStudio() -> boolean | True in Studio.',
        'method IsRunning() -> boolean | True when the game is running.', 'method BindToRenderStep(name: string, priority: number, f: (dt: number) -> ()) | Bind a function to render step.',
        'method UnbindFromRenderStep(name: string) | Unbind a render step function.'],
      UserInputService: ['event InputBegan(input: InputObject, gameProcessed: boolean) | Fires when input starts (key down, click, touch).',
        'event InputEnded(input: InputObject, gameProcessed: boolean) | Fires when input ends.', 'event InputChanged(input: InputObject, gameProcessed: boolean) | Fires when input changes (mouse move).',
        'event JumpRequest() | Fires when the player requests a jump.', 'event TouchTap(positions: {Vector2}, gameProcessed: boolean) | Touch tap.',
        'event LastInputTypeChanged(type: Enum.UserInputType) | Input device changed.', 'method IsKeyDown(key: Enum.KeyCode) -> boolean | True if the key is held.',
        'method IsMouseButtonPressed(button: Enum.UserInputType) -> boolean | True if the mouse button is held.', 'method GetMouseLocation() -> Vector2 | Mouse position in pixels.',
        'method GetMouseDelta() -> Vector2 | Mouse movement since last frame.', 'method GetKeysPressed() -> {InputObject} | Keys held.',
        'method GetLastInputType() -> Enum.UserInputType | Most recent input type.', 'prop MouseBehavior: Enum.MouseBehavior | Lock or free the mouse.',
        'prop MouseIconEnabled: boolean | Mouse icon visibility.', 'prop TouchEnabled: boolean | Device has a touch screen.', 'prop KeyboardEnabled: boolean | Device has a keyboard.',
        'prop GamepadEnabled: boolean | Device has a gamepad.', 'prop MouseEnabled: boolean | Device has a mouse.'],
      TweenService: ['method Create(instance: Instance, tweenInfo: TweenInfo, goals: {[string]: any}) -> Tween | Creates a Tween; call :Play() to start it.',
        'method GetValue(alpha: number, style: Enum.EasingStyle, direction: Enum.EasingDirection) -> number | Eased alpha value.',
        'method SmoothDamp(current: T, target: T, velocity: T, smoothTime: number, maxSpeed: number?, dt: number?) -> (T, T) | Smooth damping.'],
      ReplicatedStorage: [], ServerStorage: [], ServerScriptService: [], ReplicatedFirst: ['method RemoveDefaultLoadingScreen() | Removes the default loading screen.'],
      StarterPack: [], StarterGui: ['method SetCore(name: string, value: any) | Configure core GUI behaviour (e.g. "SendNotification").', 'method GetCore(name: string) -> any | Read a core setting.',
        'method SetCoreGuiEnabled(type: Enum.CoreGuiType, enabled: boolean) | Show or hide core GUI (backpack, chat...).', 'method GetCoreGuiEnabled(type: Enum.CoreGuiType) -> boolean | Is core GUI enabled.',
        'prop ResetPlayerGuiOnSpawn: boolean | Reset PlayerGui on respawn.'],
      StarterPlayer: ['prop CharacterWalkSpeed: number | Default walk speed.', 'prop CharacterJumpPower: number | Default jump power.', 'prop StarterPlayerScripts: StarterPlayerScripts | Scripts copied to each player.',
        'prop StarterCharacterScripts: StarterCharacterScripts | Scripts copied to each character.'],
      Workspace: ['prop CurrentCamera: Camera | The local camera.', 'prop Gravity: number | Gravity in studs/s².', 'prop Terrain: Terrain | The terrain object.',
        'prop FallenPartsDestroyHeight: number | Y below which parts are destroyed.', 'prop DistributedGameTime: number | Seconds the game has run.',
        'method Raycast(origin: Vector3, direction: Vector3, params: RaycastParams?) -> RaycastResult? | Casts a ray; returns Instance, Position, Normal, Material.',
        'method Spherecast(origin: Vector3, radius: number, direction: Vector3, params: RaycastParams?) -> RaycastResult? | Casts a sphere.',
        'method Blockcast(cframe: CFrame, size: Vector3, direction: Vector3, params: RaycastParams?) -> RaycastResult? | Casts a block.',
        'method GetPartBoundsInBox(cframe: CFrame, size: Vector3, params: OverlapParams?) -> {BasePart} | Parts whose bounds overlap a box.',
        'method GetPartBoundsInRadius(position: Vector3, radius: number, params: OverlapParams?) -> {BasePart} | Parts whose bounds overlap a sphere.',
        'method GetPartsInPart(part: BasePart, params: OverlapParams?) -> {BasePart} | Parts overlapping a part\'s geometry.',
        'method GetServerTimeNow() -> number | Synced server time.', 'method GetRealPhysicsFPS() -> number | Physics frame rate.'],
      Lighting: ['prop ClockTime: number | Time of day (0-24).', 'prop TimeOfDay: string | Time of day as "hh:mm:ss".', 'prop Brightness: number | Light intensity.',
        'prop Ambient: Color3 | Ambient color.', 'prop OutdoorAmbient: Color3 | Outdoor ambient color.', 'prop FogEnd: number | Fog end distance.', 'prop FogColor: Color3 | Fog color.',
        'prop GlobalShadows: boolean | Enable shadows.', 'prop ExposureCompensation: number | Exposure.', 'method GetMinutesAfterMidnight() -> number | Minutes after midnight.',
        'method SetMinutesAfterMidnight(minutes: number) | Set time of day.', 'method GetSunDirection() -> Vector3 | Sun direction.'],
      SoundService: ['prop AmbientReverb: Enum.ReverbType | Ambient reverb.', 'prop RespectFilteringEnabled: boolean | Replicate sounds from clients.', 'method PlayLocalSound(sound: Sound) | Play a sound locally.'],
      DataStoreService: ['method GetDataStore(name: string, scope: string?) -> DataStore | Get a DataStore (GetAsync, SetAsync, UpdateAsync, RemoveAsync, IncrementAsync).',
        'method GetOrderedDataStore(name: string, scope: string?) -> OrderedDataStore | Ordered DataStore for leaderboards (GetSortedAsync).',
        'method GetGlobalDataStore() -> GlobalDataStore | The default DataStore.', 'method GetRequestBudgetForRequestType(type: Enum.DataStoreRequestType) -> number | Remaining request budget.',
        'method ListDataStoresAsync(prefix: string?, pageSize: number?) -> DataStoreListingPages | List DataStores.'],
      HttpService: ['method JSONEncode(value: any) -> string | Encode a table as JSON.', 'method JSONDecode(json: string) -> any | Decode JSON into a table.',
        'method GenerateGUID(wrapInBraces: boolean?) -> string | Random GUID.', 'method GetAsync(url: string, nocache: boolean?, headers: table?) -> string | HTTP GET (server only).',
        'method PostAsync(url: string, data: string, contentType: Enum.HttpContentType?, compress: boolean?, headers: table?) -> string | HTTP POST (server only).',
        'method RequestAsync(options: {Url: string, Method: string?, Headers: table?, Body: string?}) -> table | Full HTTP request.', 'method UrlEncode(input: string) -> string | URL-encode a string.',
        'prop HttpEnabled: boolean | Whether HTTP requests are allowed.'],
      MarketplaceService: ['method PromptProductPurchase(player: Player, productId: number) | Prompt a developer product purchase.',
        'method PromptGamePassPurchase(player: Player, gamePassId: number) | Prompt a game pass purchase.', 'method PromptPurchase(player: Player, assetId: number) | Prompt an asset purchase.',
        'method UserOwnsGamePassAsync(userId: number, gamePassId: number) -> boolean | Does the user own the pass (yields).',
        'method GetProductInfo(assetId: number, infoType: Enum.InfoType?) -> table | Product information.', 'method PlayerOwnsAsset(player: Player, assetId: number) -> boolean | Asset ownership.',
        'prop ProcessReceipt: (receiptInfo: table) -> Enum.ProductPurchaseDecision | Callback that grants developer products.',
        'event PromptGamePassPurchaseFinished(player: Player, gamePassId: number, wasPurchased: boolean) | Game pass prompt closed.',
        'event PromptProductPurchaseFinished(userId: number, productId: number, isPurchased: boolean) | Product prompt closed.'],
      CollectionService: ['method GetTagged(tag: string) -> {Instance} | All instances with the tag.', 'method AddTag(instance: Instance, tag: string) | Add a tag.',
        'method RemoveTag(instance: Instance, tag: string) | Remove a tag.', 'method HasTag(instance: Instance, tag: string) -> boolean | Does the instance have the tag.',
        'method GetTags(instance: Instance) -> {string} | Tags on an instance.', 'method GetInstanceAddedSignal(tag: string) -> RBXScriptSignal | Fires when a tag is added.',
        'method GetInstanceRemovedSignal(tag: string) -> RBXScriptSignal | Fires when a tag is removed.', 'method GetAllTags() -> {string} | Every tag in use.'],
      Debris: ['method AddItem(item: Instance, lifetime: number?) | Destroy item after lifetime seconds without yielding.'],
      PhysicsService: ['method RegisterCollisionGroup(name: string) | Create a collision group.', 'method CollisionGroupSetCollidable(a: string, b: string, collidable: boolean) | Set whether two groups collide.',
        'method CollisionGroupsAreCollidable(a: string, b: string) -> boolean | Do two groups collide.', 'method UnregisterCollisionGroup(name: string) | Remove a collision group.',
        'method IsCollisionGroupRegistered(name: string) -> boolean | Is the group registered.', 'method GetRegisteredCollisionGroups() -> {table} | All groups.'],
      PathfindingService: ['method CreatePath(params: {AgentRadius: number?, AgentHeight: number?, AgentCanJump: boolean?, WaypointSpacing: number?, Costs: table?}?) -> Path | Create a Path (ComputeAsync, GetWaypoints).'],
      ContextActionService: ['method BindAction(name: string, f: (actionName: string, state: Enum.UserInputState, input: InputObject) -> Enum.ContextActionResult?, createTouchButton: boolean, ...: Enum.KeyCode | Enum.UserInputType) | Bind input to an action.',
        'method UnbindAction(name: string) | Unbind an action.', 'method BindActionAtPriority(name: string, f: function, createTouchButton: boolean, priority: number, ...: any) | Bind at a priority.',
        'method SetTitle(name: string, title: string) | Touch button title.', 'method SetImage(name: string, image: string) | Touch button image.', 'method SetPosition(name: string, position: UDim2) | Touch button position.'],
      TeleportService: ['method TeleportAsync(placeId: number, players: {Player}, options: TeleportOptions?) -> TeleportAsyncResult | Teleport players to a place.',
        'method Teleport(placeId: number, player: Player?) | Legacy teleport.', 'method ReserveServer(placeId: number) -> (string, string) | Reserve a private server.',
        'method GetLocalPlayerTeleportData() -> any | Data sent with the teleport (client).', 'event TeleportInitFailed(player: Player, result: Enum.TeleportResult, message: string) | Teleport failed.'],
      BadgeService: ['method AwardBadge(userId: number, badgeId: number) -> boolean | Award a badge (yields).', 'method UserHasBadgeAsync(userId: number, badgeId: number) -> boolean | Does the user own the badge.',
        'method GetBadgeInfoAsync(badgeId: number) -> table | Badge information.'],
      MessagingService: ['method PublishAsync(topic: string, message: any) | Publish to all servers.', 'method SubscribeAsync(topic: string, callback: (message: {Data: any, Sent: number}) -> ()) -> RBXScriptConnection | Subscribe to a topic.'],
      MemoryStoreService: ['method GetSortedMap(name: string) -> MemoryStoreSortedMap | Sorted map (SetAsync, GetAsync, GetRangeAsync).', 'method GetQueue(name: string, invisibilityTimeout: number?) -> MemoryStoreQueue | Queue.',
        'method GetHashMap(name: string) -> MemoryStoreHashMap | Hash map.'],
      TextChatService: ['prop ChatVersion: Enum.ChatVersion | Chat system version.', 'event MessageReceived(message: TextChatMessage) | A message was received.',
        'event SendingMessage(message: TextChatMessage) | The local user is sending a message.', 'prop OnIncomingMessage: (message: TextChatMessage) -> TextChatMessageProperties? | Callback to style incoming messages.',
        'method DisplayBubble(partOrCharacter: Instance, message: string) | Show a chat bubble.'],
      ProximityPromptService: ['event PromptTriggered(prompt: ProximityPrompt, player: Player) | Any prompt triggered.', 'event PromptShown(prompt: ProximityPrompt, inputType: Enum.ProximityPromptInputType) | Prompt shown.',
        'prop Enabled: boolean | Whether prompts are enabled.', 'prop MaxPromptsVisible: number | Max visible prompts.'],
      GuiService: ['method GetGuiInset() -> (Vector2, Vector2) | Top-left and bottom-right inset of the core GUI.', 'prop SelectedObject: GuiObject? | Gamepad-selected object.',
        'method IsTenFootInterface() -> boolean | True on console.', 'prop MenuIsOpen: boolean | Is the Roblox menu open.'],
      Teams: ['method GetTeams() -> {Team} | All teams.'],
      Chat: ['method Chat(partOrCharacter: Instance, message: string, color: Enum.ChatColor?) | Legacy bubble chat.', 'method FilterStringForBroadcast(s: string, from: Player) -> string | Legacy filter.'],
      TextService: ['method FilterStringAsync(text: string, fromUserId: number, context: Enum.TextFilterContext?) -> TextFilterResult | Filter user text (required before showing to others).',
        'method GetTextSize(text: string, size: number, font: Enum.Font, frameSize: Vector2) -> Vector2 | Size of rendered text.'],
      LocalizationService: ['method GetCountryRegionForPlayerAsync(player: Player) -> string | Country code.', 'prop RobloxLocaleId: string | Player locale.'],
      GroupService: ['method GetGroupInfoAsync(groupId: number) -> table | Group info.', 'method GetGroupsAsync(userId: number) -> {table} | Groups of a user.'],
      ContentProvider: ['method PreloadAsync(contentIds: {Instance | string}, callback: ((contentId: string, status: Enum.AssetFetchStatus) -> ())?) | Preload assets (yields).',
        'prop RequestQueueSize: number | Assets waiting to load.'],
      AssetService: ['method CreateEditableImage(options: table?) -> EditableImage | Create an EditableImage.', 'method CreateEditableMeshAsync(content: Content, options: table?) -> EditableMesh | Create an EditableMesh.'],
      InsertService: ['method LoadAsset(assetId: number) -> Model | Load an asset you own.'],
      SocialService: ['method PromptGameInvite(player: Player, options: ExperienceInviteOptions?) | Show the invite prompt.', 'method CanSendGameInviteAsync(player: Player) -> boolean | Can the player invite.'],
      VRService: ['prop VREnabled: boolean | Is a VR headset connected.', 'method GetUserCFrame(type: Enum.UserCFrame) -> CFrame | Headset/controller CFrame.'],
      HapticService: ['method SetMotor(inputType: Enum.UserInputType, motor: Enum.VibrationMotor, ...: any) | Vibrate a gamepad.'],
      AnalyticsService: ['method LogCustomEvent(player: Player, eventName: string, value: number?, customFields: table?) | Log a custom analytics event.',
        'method LogEconomyEvent(player: Player, flowType: Enum.AnalyticsEconomyFlowType, currency: string, amount: number, endingBalance: number, transactionType: string, itemSku: string?, customFields: table?) | Log an economy event.'],
      PolicyService: ['method GetPolicyInfoForPlayerAsync(player: Player) -> table | Regional policy info (e.g. ArePaidRandomItemsRestricted).'],
      UserService: ['method GetUserInfosByUserIdsAsync(userIds: {number}) -> {table} | Display names and usernames.'],
      ServerScriptStorage: []
    },

    dataModel: [
      'method GetService(className: string) -> Instance | Returns the service with the given class name, creating it if needed.',
      'method FindService(className: string) -> Instance? | Returns the service if it already exists.',
      'method BindToClose(f: () -> ()) | Runs f before the server shuts down (save data here).',
      'method IsLoaded() -> boolean | True once the client has loaded the game.',
      'event Loaded() | Fires when the game finishes loading on the client.',
      'prop PlaceId: number | Id of this place.', 'prop GameId: number | Id of the experience (universe).',
      'prop JobId: string | Id of this server instance.', 'prop PlaceVersion: number | Version of this place.',
      'prop CreatorId: number | User or group that owns the place.', 'prop CreatorType: Enum.CreatorType | User or Group.',
      'prop PrivateServerId: string | Private server id, or "".', 'prop PrivateServerOwnerId: number | Private server owner, or 0.'
    ],

    enums: {
      KeyCode: 'Unknown Backspace Tab Return Escape Space Zero One Two Three Four Five Six Seven Eight Nine A B C D E F G H I J K L M N O P Q R S T U V W X Y Z Delete Up Down Right Left Insert Home End PageUp PageDown F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 LeftShift RightShift LeftControl RightControl LeftAlt RightAlt CapsLock Minus Equals Comma Period Slash Semicolon Quote LeftBracket RightBracket BackSlash Backquote ButtonA ButtonB ButtonX ButtonY ButtonL1 ButtonR1 ButtonL2 ButtonR2 ButtonL3 ButtonR3 ButtonStart ButtonSelect DPadUp DPadDown DPadLeft DPadRight Thumbstick1 Thumbstick2 MouseLeftButton MouseRightButton',
      UserInputType: 'MouseButton1 MouseButton2 MouseButton3 MouseWheel MouseMovement Touch Keyboard Focus Accelerometer Gyro Gamepad1 Gamepad2 Gamepad3 Gamepad4 TextInput None',
      UserInputState: 'Begin Change End Cancel None',
      Material: 'Plastic SmoothPlastic Neon Wood WoodPlanks Marble Slate Concrete Granite Brick Pebble Cobblestone CorrodedMetal DiamondPlate Foil Metal Grass Sand Fabric Ice Glass ForceField Air Water Rock Glacier Snow Sandstone Mud Basalt Ground CrackedLava Asphalt LeafyGrass Salt Limestone Pavement Cardboard Carpet CeramicTiles ClayRoofTiles RoofShingles Leather Plaster Rubber',
      EasingStyle: 'Linear Sine Back Quad Quart Quint Bounce Elastic Exponential Circular Cubic',
      EasingDirection: 'In Out InOut',
      PartType: 'Ball Block Cylinder Wedge CornerWedge',
      HumanoidStateType: 'FallingDown Ragdoll GettingUp Jumping Swimming Freefall Flying Landed Running RunningNoPhysics StrafingNoPhysics Climbing Seated PlatformStanding Dead Physics None',
      HumanoidRigType: 'R6 R15',
      Font: 'Legacy Arial ArialBold SourceSans SourceSansBold SourceSansSemibold SourceSansLight SourceSansItalic Bodoni Garamond Cartoon Code Highway SciFi Arcade Fantasy Antique Gotham GothamMedium GothamBold GothamBlack AmaticSC Bangers Creepster DenkOne Fondamento FredokaOne GrenzeGotisch IndieFlower JosefinSans Jura Kalam LuckiestGuy Merriweather Michroma Nunito Oswald PatrickHand PermanentMarker Roboto RobotoCondensed RobotoMono Sarpanch SpecialElite TitilliumWeb Ubuntu BuilderSans BuilderSansMedium BuilderSansBold BuilderSansExtraBold',
      FontWeight: 'Thin ExtraLight Light Regular Medium SemiBold Bold ExtraBold Heavy',
      FontStyle: 'Normal Italic',
      TextXAlignment: 'Left Right Center', TextYAlignment: 'Top Center Bottom',
      SortOrder: 'Name Custom LayoutOrder', FillDirection: 'Horizontal Vertical',
      HorizontalAlignment: 'Center Left Right', VerticalAlignment: 'Center Top Bottom',
      ZIndexBehavior: 'Global Sibling', AutomaticSize: 'None X Y XY',
      ScaleType: 'Stretch Slice Tile Fit Crop', SizeConstraint: 'RelativeXY RelativeXX RelativeYY',
      CameraType: 'Fixed Attach Watch Track Follow Custom Scriptable Orbital',
      MouseBehavior: 'Default LockCenter LockCurrentPosition',
      RaycastFilterType: 'Exclude Include',
      NormalId: 'Top Bottom Back Front Right Left', Axis: 'X Y Z',
      CoreGuiType: 'PlayerList Health Backpack Chat All EmotesMenu SelfView Captures',
      PlaybackState: 'Begin Delayed Playing Paused Completed Cancelled',
      ProductPurchaseDecision: 'NotProcessedYet PurchaseGranted',
      SurfaceType: 'Smooth Glue Weld Studs Inlet Universal Hinge Motor SteppingMotor SmoothNoOutlines',
      AnimationPriority: 'Idle Movement Action Action2 Action3 Action4 Core',
      ThumbnailType: 'HeadShot AvatarBust AvatarThumbnail', ThumbnailSize: 'Size48x48 Size60x60 Size100x100 Size150x150 Size180x180 Size352x352 Size420x420',
      ContextActionResult: 'Pass Sink', InfoType: 'Asset Product GamePass Subscription Bundle',
      ExplosionType: 'NoCraters Craters', ParticleOrientation: 'FacingCamera FacingCameraWorldUp VelocityParallel VelocityPerpendicular',
      DataStoreRequestType: 'GetAsync SetIncrementAsync UpdateAsync GetSortedAsync SetIncrementSortedAsync OnUpdate',
      HttpContentType: 'ApplicationJson ApplicationXml ApplicationUrlEncoded TextPlain TextXml',
      MessageType: 'MessageOutput MessageInfo MessageWarning MessageError',
      ActuatorType: 'None Motor Servo', ApplyStrokeMode: 'Contextual Border', LineJoinMode: 'Round Bevel Miter',
      ResamplerMode: 'Default Pixelated', TeleportResult: 'Success Failure GameNotFound GameEnded GameFull Unauthorized Flooded IsTeleporting',
      ChatVersion: 'LegacyChatService TextChatService', KeyInterpolationMode: 'Constant Linear Cubic',
      ScreenOrientation: 'LandscapeLeft LandscapeRight LandscapeSensor Portrait Sensor',
      ModifierKey: 'Shift Ctrl Alt Meta', MembershipType: 'None Premium', TweenStatus: 'Canceled Completed',
      HighlightDepthMode: 'AlwaysOnTop Occluded', PathStatus: 'Success ClosestNoPath ClosestOutOfRange FailStartNotEmpty FailFinishNotEmpty NoPath',
      PathWaypointAction: 'Walk Jump Custom',
      ProximityPromptStyle: 'Default Custom', ProximityPromptExclusivity: 'OnePerButton OneGlobally AlwaysShow'
    },

    classes: 'Part MeshPart WedgePart TrussPart SpawnLocation Seat VehicleSeat UnionOperation Model Folder Configuration Actor Script LocalScript ModuleScript RemoteEvent UnreliableRemoteEvent RemoteFunction BindableEvent BindableFunction IntValue NumberValue StringValue BoolValue ObjectValue CFrameValue Vector3Value Color3Value BrickColorValue RayValue Humanoid HumanoidDescription Animator Animation AnimationController Tool Accessory Attachment Weld WeldConstraint Motor6D HingeConstraint BallSocketConstraint RopeConstraint RodConstraint SpringConstraint PrismaticConstraint AlignPosition AlignOrientation LinearVelocity AngularVelocity VectorForce Torque BodyVelocity BodyPosition BodyGyro Beam Trail ParticleEmitter Fire Smoke Sparkles Explosion ForceField Highlight PointLight SpotLight SurfaceLight Sound SoundGroup Decal Texture SurfaceAppearance SpecialMesh ClickDetector ProximityPrompt ScreenGui BillboardGui SurfaceGui Frame ScrollingFrame CanvasGroup TextLabel TextButton TextBox ImageLabel ImageButton ViewportFrame VideoFrame UIListLayout UIGridLayout UITableLayout UIPageLayout UICorner UIStroke UIGradient UIPadding UIScale UIAspectRatioConstraint UISizeConstraint UITextSizeConstraint UIFlexItem Camera Team Sky Atmosphere Clouds BloomEffect BlurEffect ColorCorrectionEffect DepthOfFieldEffect SunRaysEffect Dialog DialogChoice PathfindingModifier PathfindingLink ProximityPrompt WrapLayer WrapTarget'
  };

  // ---------- parse DSL ----------
  const ENTRY = /^(fn|prop|method|event)\s+([A-Za-z_][\w]*)(.*?)\s*(?:\|\s*(.*))?$/;
  function parseList(list, owner, sep) {
    const out = {};
    for (const line of list) {
      const m = ENTRY.exec(line);
      if (!m) continue;
      const [, kind, name, sigRaw, doc] = m;
      let sig = sigRaw.trim();
      let params = null;
      if (kind === 'fn' || kind === 'method' || kind === 'event') {
        const pm = /^\((.*?)\)(?:\s*->\s*(.*))?$/.exec(sig);
        params = pm ? splitParams(pm[1]) : [];
      }
      out[name] = { kind, name, sig, params, doc: doc || '', owner, sep };
    }
    return out;
  }
  function splitParams(s) {
    const res = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(' || ch === '{' || ch === '<') depth++;
      else if (ch === ')' || ch === '}' || ch === '>') depth--;
      if (ch === ',' && depth === 0) { if (cur.trim()) res.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) res.push(cur.trim());
    return res;
  }

  const API = {
    globals: parseList(RAW.globals, null, ''),
    libs: {}, datatypes: {}, services: {},
    instance: parseList(RAW.instance, 'Instance', ''),
    common: parseList(RAW.common, null, '.'),
    commonMethods: parseList(RAW.commonMethods, null, ':'),
    dataModel: parseList(RAW.dataModel, 'game', ''),
    enums: {},
    classes: Array.from(new Set(RAW.classes.split(/\s+/))).sort(),
    serviceNames: Object.keys(RAW.services).sort(),
    splitParams
  };
  for (const k in RAW.libs) API.libs[k] = parseList(RAW.libs[k], k, '.');
  for (const k in RAW.datatypes) API.datatypes[k] = parseList(RAW.datatypes[k], k, '.');
  for (const k in RAW.services) API.services[k] = parseList(RAW.services[k], k, '');
  for (const k in RAW.enums) API.enums[k] = RAW.enums[k].split(/\s+/);

  /** Render an entry as a Luau-ish signature string for display. */
  API.display = function (e) {
    if (!e) return '';
    const prefix = e.owner ? e.owner + (e.kind === 'method' ? ':' : '.') : '';
    if (e.kind === 'prop') return `${prefix}${e.name}${e.sig.startsWith(':') ? e.sig : ': ' + e.sig}`;
    if (e.kind === 'event') return `${prefix}${e.name}: RBXScriptSignal${e.sig}`;
    return `function ${prefix}${e.name}${e.sig}`;
  };

  root.CE = root.CE || {};
  root.CE.RobloxAPI = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
