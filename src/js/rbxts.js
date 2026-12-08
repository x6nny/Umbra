/*
 * roblox-ts support: Roblox type declarations for Monaco's TypeScript engine, snippets,
 * and loading of a project's real @rbxts packages from node_modules.
 */
(function () {
  'use strict';
  const CE = window.CE;

  function buildBuiltinTypes() {
    const API = CE.RobloxAPI;
    const enumNs = Object.keys(API.enums).map(name => {
      const items = API.enums[name].map(i => `\t\tconst ${i}: Enum.${name};`).join('\n');
      return `\ttype ${name} = EnumItem & { readonly EnumType: "${name}" };\n\tnamespace ${name} {\n${items}\n\t\tfunction GetEnumItems(): Array<Enum.${name}>;\n\t}`;
    }).join('\n');

    const services = API.serviceNames;
    const svcIfaces = services.filter(s => !BUILTIN_SERVICE_IFACES.includes(s)).map(s => `interface ${s} extends Instance {}`).join('\n');
    const svcMap = services.map(s => `\t${s}: ${s};`).join('\n');
    const svcModule = services.map(s => `\texport const ${s}: ${s};`).join('\n');
    const classes = API.classes.filter(c => !KNOWN_CLASSES.includes(c));
    const classIfaces = classes.map(c => `interface ${c} extends Instance {}`).join('\n');
    const creatable = [...API.classes, ...KNOWN_CLASSES].filter((v, i, a) => a.indexOf(v) === i).map(c => `\t${c}: ${c};`).join('\n');

    return `${CORE_DTS}
${svcIfaces}
${classIfaces}
interface Services {
${svcMap}
}
interface CreatableInstances {
${creatable}
}
interface Instances extends CreatableInstances, Services {
	Instance: Instance; BasePart: BasePart; GuiObject: GuiObject; GuiButton: GuiButton; ValueBase: ValueBase; LuaSourceContainer: LuaSourceContainer; Player: Player;
}
declare namespace Enum {
	interface EnumItem { readonly Name: string; readonly Value: number; readonly EnumType: string; IsA(enumName: string): boolean; }
${enumNs}
}
declare module "@rbxts/services" {
${svcModule}
}
`;
  }

  const BUILTIN_SERVICE_IFACES = ['Players', 'RunService', 'UserInputService', 'TweenService', 'Workspace', 'DataStoreService', 'HttpService', 'MarketplaceService', 'CollectionService', 'Debris', 'ReplicatedStorage', 'ServerStorage', 'ServerScriptService', 'Lighting', 'StarterGui', 'PathfindingService', 'ContextActionService', 'TeleportService', 'SoundService'];
  const KNOWN_CLASSES = ['Part', 'BasePart', 'MeshPart', 'Model', 'Folder', 'Humanoid', 'Player', 'Camera', 'Sound', 'RemoteEvent', 'RemoteFunction', 'UnreliableRemoteEvent', 'BindableEvent', 'BindableFunction',
    'IntValue', 'NumberValue', 'StringValue', 'BoolValue', 'ObjectValue', 'Script', 'LocalScript', 'ModuleScript', 'GuiObject', 'GuiButton', 'Frame', 'ScrollingFrame', 'TextLabel', 'TextButton', 'TextBox',
    'ImageLabel', 'ImageButton', 'ScreenGui', 'BillboardGui', 'SurfaceGui', 'Tool', 'Attachment', 'ParticleEmitter', 'PointLight', 'ProximityPrompt', 'ClickDetector', 'Animation', 'Animator',
    'AnimationTrack', 'Tween', 'WeldConstraint', 'Weld', 'Motor6D', 'Team', 'SpawnLocation', 'Highlight', 'UICorner', 'UIStroke', 'UIListLayout', 'UIPadding', 'UIGradient', 'Decal', 'Texture', 'PlayerGui',
    'Backpack', 'DataStore', 'OrderedDataStore', 'Path', 'ValueBase', 'LuaSourceContainer'];

  const CORE_DTS = String.raw`
/** roblox-ts built-in typings (lightweight). Open a roblox-ts project with node_modules installed for full @rbxts/types. */
type Callback = (...args: Array<any>) => any;
type LuaTuple<T extends Array<any>> = T & { readonly LUA_TUPLE: never };
interface thread { readonly __thread: never }
type AttributeValue = string | boolean | number | UDim | UDim2 | BrickColor | Color3 | Vector2 | Vector3 | CFrame | NumberSequence | ColorSequence | NumberRange | Rect | Font | undefined;

interface Array<T> { size(): number; isEmpty(): boolean; remove(index: number): T | undefined; unorderedRemove(index: number): T | undefined; insert(index: number, value: T): void; }
interface ReadonlyArray<T> { size(): number; isEmpty(): boolean; }
interface String { size(): number; }

declare function print(...params: Array<unknown>): void;
declare function warn(...params: Array<unknown>): void;
declare function error(message?: unknown, level?: number): never;
declare function tick(): number;
declare function time(): number;
declare function wait(seconds?: number): LuaTuple<[number, number]>;
declare function delay(seconds: number, callback: Callback): void;
declare function spawn(callback: Callback): void;
declare function tostring(value: unknown): string;
declare function tonumber(value: unknown, base?: number): number | undefined;
declare function pcall<T extends Array<any>, U>(func: (...args: T) => U, ...args: T): LuaTuple<[true, U] | [false, string]>;
declare function typeOf(value: unknown): string;
declare function typeIs<T extends keyof CheckableTypes>(value: unknown, type: T): value is CheckableTypes[T];
declare function classIs<T extends keyof Instances>(instance: Instance, className: T): instance is Instances[T];
declare function setmetatable<T extends object>(object: T, metatable: object): T;
declare function getmetatable(object: object): object | undefined;
declare function require(moduleScript: ModuleScript | number): unknown;
declare function identity<T>(value: T): T;
/** roblox-ts macro: returns multiple values (LuaTuple). */
declare function $tuple<T extends Array<any>>(...values: T): LuaTuple<T>;
/** roblox-ts macro: numeric range for for-of loops. */
declare function $range(start: number, finish: number, step?: number): Iterable<number>;
declare function $print(...params: Array<unknown>): void;
declare function $warn(...params: Array<unknown>): void;
declare function $error(message?: unknown, level?: number): never;
declare function $nameof(value: unknown): string;
declare function $getModuleTree(module: string): [Instance, Array<string>];
interface CheckableTypes { nil: undefined; boolean: boolean; string: string; number: number; table: object; userdata: unknown; function: Callback; thread: thread; vector: Vector3;
	Instance: Instance; Vector3: Vector3; Vector2: Vector2; CFrame: CFrame; Color3: Color3; UDim: UDim; UDim2: UDim2; BrickColor: BrickColor; EnumItem: Enum.EnumItem; RBXScriptSignal: RBXScriptSignal; RBXScriptConnection: RBXScriptConnection; }

declare namespace task {
	function wait(duration?: number): number;
	function spawn<T extends Array<any>>(callback: (...args: T) => void, ...args: T): thread;
	function defer<T extends Array<any>>(callback: (...args: T) => void, ...args: T): thread;
	function delay<T extends Array<any>>(duration: number, callback: (...args: T) => void, ...args: T): thread;
	function cancel(thread: thread): void;
	function synchronize(): void;
	function desynchronize(): void;
}
declare namespace math {
	const pi: number; const huge: number;
	function abs(x: number): number; function ceil(x: number): number; function floor(x: number): number; function round(x: number): number;
	function clamp(x: number, min: number, max: number): number; function min(...values: Array<number>): number; function max(...values: Array<number>): number;
	function sqrt(x: number): number; function pow(x: number, y: number): number; function exp(x: number): number; function log(x: number, base?: number): number; function log10(x: number): number;
	function sin(x: number): number; function cos(x: number): number; function tan(x: number): number; function asin(x: number): number; function acos(x: number): number; function atan(x: number): number; function atan2(y: number, x: number): number;
	function rad(x: number): number; function deg(x: number): number; function random(m?: number, n?: number): number; function randomseed(seed: number): void; function sign(x: number): number;
	function noise(x: number, y?: number, z?: number): number; function fmod(x: number, y: number): number; function lerp(a: number, b: number, t: number): number;
	function map(x: number, inmin: number, inmax: number, outmin: number, outmax: number): number;
}
declare namespace os { function time(): number; function clock(): number; function date(format?: string, time?: number): string; function difftime(t2: number, t1: number): number; }
declare namespace debug { function traceback(message?: string, level?: number): string; function profilebegin(label: string): void; function profileend(): void; }
declare namespace utf8 { function char(...codepoints: Array<number>): string; function len(s: string): number | undefined; function codes(s: string): IterableFunction<LuaTuple<[number, number]>>; }
type IterableFunction<T> = Iterable<T> & (() => T);

interface RBXScriptConnection { readonly Connected: boolean; Disconnect(): void; }
interface RBXScriptSignal<T extends Callback = Callback> {
	Connect(callback: T): RBXScriptConnection;
	Once(callback: T): RBXScriptConnection;
	ConnectParallel(callback: T): RBXScriptConnection;
	Wait(): LuaTuple<Parameters<T>>;
}

interface Vector3 {
	readonly X: number; readonly Y: number; readonly Z: number; readonly Magnitude: number; readonly Unit: Vector3;
	add(v: Vector3): Vector3; sub(v: Vector3): Vector3; mul(v: Vector3 | number): Vector3; div(v: Vector3 | number): Vector3; idiv(v: Vector3 | number): Vector3;
	Lerp(goal: Vector3, alpha: number): Vector3; Dot(other: Vector3): number; Cross(other: Vector3): Vector3; FuzzyEq(other: Vector3, epsilon?: number): boolean;
	Abs(): Vector3; Ceil(): Vector3; Floor(): Vector3; Sign(): Vector3; Angle(other: Vector3, axis?: Vector3): number; Min(...v: Array<Vector3>): Vector3; Max(...v: Array<Vector3>): Vector3;
}
interface Vector3Constructor {
	new (x?: number, y?: number, z?: number): Vector3;
	readonly zero: Vector3; readonly one: Vector3; readonly xAxis: Vector3; readonly yAxis: Vector3; readonly zAxis: Vector3;
	FromNormalId(normal: Enum.NormalId): Vector3; FromAxis(axis: Enum.Axis): Vector3;
}
declare const Vector3: Vector3Constructor;
interface Vector2 {
	readonly X: number; readonly Y: number; readonly Magnitude: number; readonly Unit: Vector2;
	add(v: Vector2): Vector2; sub(v: Vector2): Vector2; mul(v: Vector2 | number): Vector2; div(v: Vector2 | number): Vector2;
	Lerp(goal: Vector2, alpha: number): Vector2; Dot(other: Vector2): number; Cross(other: Vector2): number;
}
declare const Vector2: { new (x?: number, y?: number): Vector2; readonly zero: Vector2; readonly one: Vector2; readonly xAxis: Vector2; readonly yAxis: Vector2 };
interface CFrame {
	readonly Position: Vector3; readonly Rotation: CFrame; readonly X: number; readonly Y: number; readonly Z: number;
	readonly LookVector: Vector3; readonly RightVector: Vector3; readonly UpVector: Vector3; readonly XVector: Vector3; readonly YVector: Vector3; readonly ZVector: Vector3;
	mul(other: CFrame): CFrame; mul(v: Vector3): Vector3; add(v: Vector3): CFrame; sub(v: Vector3): CFrame;
	Inverse(): CFrame; Lerp(goal: CFrame, alpha: number): CFrame; Orthonormalize(): CFrame;
	ToWorldSpace(cf: CFrame): CFrame; ToObjectSpace(cf: CFrame): CFrame; PointToWorldSpace(v: Vector3): Vector3; PointToObjectSpace(v: Vector3): Vector3;
	VectorToWorldSpace(v: Vector3): Vector3; VectorToObjectSpace(v: Vector3): Vector3; GetComponents(): LuaTuple<[number, number, number, number, number, number, number, number, number, number, number, number]>;
	ToEulerAnglesXYZ(): LuaTuple<[number, number, number]>; ToEulerAnglesYXZ(): LuaTuple<[number, number, number]>; ToOrientation(): LuaTuple<[number, number, number]>; ToAxisAngle(): LuaTuple<[Vector3, number]>;
	FuzzyEq(other: CFrame, epsilon?: number): boolean;
}
interface CFrameConstructor {
	new (): CFrame; new (pos: Vector3): CFrame; new (pos: Vector3, lookAt: Vector3): CFrame; new (x: number, y: number, z: number): CFrame;
	new (x: number, y: number, z: number, qX: number, qY: number, qZ: number, qW: number): CFrame;
	new (x: number, y: number, z: number, R00: number, R01: number, R02: number, R10: number, R11: number, R12: number, R20: number, R21: number, R22: number): CFrame;
	readonly identity: CFrame;
	lookAt(at: Vector3, lookAt: Vector3, up?: Vector3): CFrame; lookAlong(at: Vector3, direction: Vector3, up?: Vector3): CFrame;
	Angles(rx: number, ry: number, rz: number): CFrame; fromEulerAnglesXYZ(rx: number, ry: number, rz: number): CFrame; fromEulerAnglesYXZ(rx: number, ry: number, rz: number): CFrame;
	fromOrientation(rx: number, ry: number, rz: number): CFrame; fromAxisAngle(axis: Vector3, angle: number): CFrame; fromMatrix(pos: Vector3, vX: Vector3, vY: Vector3, vZ?: Vector3): CFrame;
}
declare const CFrame: CFrameConstructor;
interface Color3 { readonly R: number; readonly G: number; readonly B: number; Lerp(goal: Color3, alpha: number): Color3; ToHSV(): LuaTuple<[number, number, number]>; ToHex(): string; }
declare const Color3: { new (r?: number, g?: number, b?: number): Color3; fromRGB(r?: number, g?: number, b?: number): Color3; fromHSV(h: number, s: number, v: number): Color3; fromHex(hex: string): Color3; };
interface UDim { readonly Scale: number; readonly Offset: number; add(other: UDim): UDim; sub(other: UDim): UDim; }
declare const UDim: { new (scale?: number, offset?: number): UDim };
interface UDim2 { readonly X: UDim; readonly Y: UDim; readonly Width: UDim; readonly Height: UDim; Lerp(goal: UDim2, alpha: number): UDim2; add(other: UDim2): UDim2; sub(other: UDim2): UDim2; }
declare const UDim2: { new (xScale?: number, xOffset?: number, yScale?: number, yOffset?: number): UDim2; new (x: UDim, y: UDim): UDim2; fromScale(x?: number, y?: number): UDim2; fromOffset(x?: number, y?: number): UDim2; };
interface TweenInfo { readonly Time: number; readonly EasingStyle: Enum.EasingStyle; readonly EasingDirection: Enum.EasingDirection; readonly RepeatCount: number; readonly Reverses: boolean; readonly DelayTime: number; }
declare const TweenInfo: { new (time?: number, easingStyle?: Enum.EasingStyle, easingDirection?: Enum.EasingDirection, repeatCount?: number, reverses?: boolean, delayTime?: number): TweenInfo };
interface BrickColor { readonly Name: string; readonly Number: number; readonly Color: Color3; }
declare const BrickColor: { new (name: string): BrickColor; new (n: number): BrickColor; new (color: Color3): BrickColor; random(): BrickColor; White(): BrickColor; Black(): BrickColor; Red(): BrickColor; Blue(): BrickColor; Green(): BrickColor; Yellow(): BrickColor; };
interface NumberRange { readonly Min: number; readonly Max: number; }
declare const NumberRange: { new (min: number, max?: number): NumberRange };
interface NumberSequence { readonly Keypoints: ReadonlyArray<NumberSequenceKeypoint>; }
interface NumberSequenceKeypoint { readonly Time: number; readonly Value: number; readonly Envelope: number; }
declare const NumberSequence: { new (n: number): NumberSequence; new (n0: number, n1: number): NumberSequence; new (keypoints: Array<NumberSequenceKeypoint>): NumberSequence };
declare const NumberSequenceKeypoint: { new (time: number, value: number, envelope?: number): NumberSequenceKeypoint };
interface ColorSequence { readonly Keypoints: ReadonlyArray<ColorSequenceKeypoint>; }
interface ColorSequenceKeypoint { readonly Time: number; readonly Value: Color3; }
declare const ColorSequence: { new (c: Color3): ColorSequence; new (c0: Color3, c1: Color3): ColorSequence; new (keypoints: Array<ColorSequenceKeypoint>): ColorSequence };
declare const ColorSequenceKeypoint: { new (time: number, color: Color3): ColorSequenceKeypoint };
interface Rect { readonly Min: Vector2; readonly Max: Vector2; readonly Width: number; readonly Height: number; }
declare const Rect: { new (minX: number, minY: number, maxX: number, maxY: number): Rect; new (min: Vector2, max: Vector2): Rect };
interface Random { NextInteger(min: number, max: number): number; NextNumber(min?: number, max?: number): number; NextUnitVector(): Vector3; Shuffle<T>(t: Array<T>): void; Clone(): Random; }
declare const Random: { new (seed?: number): Random };
interface RaycastParams { FilterType: Enum.RaycastFilterType; FilterDescendantsInstances: Array<Instance>; IgnoreWater: boolean; CollisionGroup: string; RespectCanCollide: boolean; AddToFilter(instances: Instance | Array<Instance>): void; }
declare const RaycastParams: { new (): RaycastParams };
interface OverlapParams { FilterType: Enum.RaycastFilterType; FilterDescendantsInstances: Array<Instance>; MaxParts: number; CollisionGroup: string; RespectCanCollide: boolean; }
declare const OverlapParams: { new (): OverlapParams };
interface RaycastResult { readonly Instance: BasePart; readonly Position: Vector3; readonly Normal: Vector3; readonly Material: Enum.Material; readonly Distance: number; }
interface Ray { readonly Origin: Vector3; readonly Direction: Vector3; readonly Unit: Ray; ClosestPoint(point: Vector3): Vector3; Distance(point: Vector3): number; }
declare const Ray: { new (origin: Vector3, direction: Vector3): Ray };
interface DateTime { readonly UnixTimestamp: number; readonly UnixTimestampMillis: number; ToIsoDate(): string; FormatLocalTime(format: string, locale: string): string; FormatUniversalTime(format: string, locale: string): string; }
declare const DateTime: { now(): DateTime; fromUnixTimestamp(seconds: number): DateTime; fromUnixTimestampMillis(ms: number): DateTime; fromIsoDate(iso: string): DateTime | undefined };
interface Font { Family: string; Weight: Enum.FontWeight; Style: Enum.FontStyle; Bold: boolean; }
declare const Font: { new (family: string, weight?: Enum.FontWeight, style?: Enum.FontStyle): Font; fromEnum(font: Enum.Font): Font; fromName(name: string, weight?: Enum.FontWeight, style?: Enum.FontStyle): Font; fromId(id: number, weight?: Enum.FontWeight, style?: Enum.FontStyle): Font };
interface PhysicalProperties { readonly Density: number; readonly Friction: number; readonly Elasticity: number; }
declare const PhysicalProperties: { new (density: number, friction?: number, elasticity?: number, frictionWeight?: number, elasticityWeight?: number): PhysicalProperties };
interface InputObject { readonly KeyCode: Enum.KeyCode; readonly UserInputType: Enum.UserInputType; readonly UserInputState: Enum.UserInputState; readonly Position: Vector3; readonly Delta: Vector3; IsModifierKeyDown(key: Enum.ModifierKey): boolean; }

interface Instance {
	Name: string;
	Parent: Instance | undefined;
	readonly ClassName: string;
	Archivable: boolean;
	readonly Changed: RBXScriptSignal<(property: any) => void>;
	readonly ChildAdded: RBXScriptSignal<(child: Instance) => void>;
	readonly ChildRemoved: RBXScriptSignal<(child: Instance) => void>;
	readonly DescendantAdded: RBXScriptSignal<(descendant: Instance) => void>;
	readonly DescendantRemoving: RBXScriptSignal<(descendant: Instance) => void>;
	readonly AncestryChanged: RBXScriptSignal<(child: Instance, parent: Instance | undefined) => void>;
	readonly AttributeChanged: RBXScriptSignal<(attribute: string) => void>;
	readonly Destroying: RBXScriptSignal<() => void>;
	FindFirstChild(name: string, recursive?: boolean): Instance | undefined;
	WaitForChild(name: string): Instance;
	WaitForChild(name: string, timeout: number): Instance | undefined;
	FindFirstChildOfClass<T extends keyof Instances>(className: T): Instances[T] | undefined;
	FindFirstChildWhichIsA<T extends keyof Instances>(className: T, recursive?: boolean): Instances[T] | undefined;
	FindFirstAncestor(name: string): Instance | undefined;
	FindFirstAncestorOfClass<T extends keyof Instances>(className: T): Instances[T] | undefined;
	FindFirstAncestorWhichIsA<T extends keyof Instances>(className: T): Instances[T] | undefined;
	FindFirstDescendant(name: string): Instance | undefined;
	GetChildren(): Array<Instance>;
	GetDescendants(): Array<Instance>;
	IsA<T extends keyof Instances>(className: T): this is Instances[T];
	IsDescendantOf(ancestor: Instance): boolean;
	IsAncestorOf(descendant: Instance): boolean;
	Destroy(): void;
	Clone(): this;
	ClearAllChildren(): void;
	GetFullName(): string;
	GetAttribute(name: string): AttributeValue;
	SetAttribute(name: string, value: AttributeValue): void;
	GetAttributes(): Map<string, AttributeValue>;
	GetAttributeChangedSignal(name: string): RBXScriptSignal<() => void>;
	GetPropertyChangedSignal<K extends keyof this>(property: K): RBXScriptSignal<() => void>;
	AddTag(tag: string): void; RemoveTag(tag: string): void; HasTag(tag: string): boolean; GetTags(): Array<string>;
}
declare const Instance: {
	new <T extends keyof CreatableInstances>(className: T, parent?: Instance): CreatableInstances[T];
	fromExisting<T extends Instance>(instance: T): T;
};
interface PVInstance extends Instance { GetPivot(): CFrame; PivotTo(targetCFrame: CFrame): void; }
interface BasePart extends PVInstance {
	Position: Vector3; Size: Vector3; CFrame: CFrame; Orientation: Vector3; Rotation: Vector3;
	Anchored: boolean; CanCollide: boolean; CanTouch: boolean; CanQuery: boolean; Massless: boolean; Locked: boolean; CastShadow: boolean;
	Transparency: number; Reflectance: number; Color: Color3; BrickColor: BrickColor; Material: Enum.Material; CollisionGroup: string;
	AssemblyLinearVelocity: Vector3; AssemblyAngularVelocity: Vector3; readonly AssemblyMass: number; readonly AssemblyRootPart: BasePart | undefined;
	readonly Touched: RBXScriptSignal<(otherPart: BasePart) => void>;
	readonly TouchEnded: RBXScriptSignal<(otherPart: BasePart) => void>;
	ApplyImpulse(impulse: Vector3): void; ApplyAngularImpulse(impulse: Vector3): void; GetMass(): number; GetTouchingParts(): Array<BasePart>;
	SetNetworkOwner(player?: Player): void; GetNetworkOwner(): Player | undefined; CanCollideWith(part: BasePart): boolean;
}
interface Part extends BasePart { Shape: Enum.PartType; }
interface MeshPart extends BasePart { MeshId: string; TextureID: string; }
interface SpawnLocation extends Part { Enabled: boolean; Neutral: boolean; TeamColor: BrickColor; Duration: number; }
interface Model extends PVInstance {
	PrimaryPart: BasePart | undefined; WorldPivot: CFrame;
	MoveTo(position: Vector3): void; GetBoundingBox(): LuaTuple<[CFrame, Vector3]>; GetExtentsSize(): Vector3; ScaleTo(newScale: number): void; GetScale(): number;
}
interface Folder extends Instance {}
interface Humanoid extends Instance {
	Health: number; MaxHealth: number; WalkSpeed: number; JumpPower: number; JumpHeight: number; UseJumpPower: boolean; HipHeight: number;
	AutoRotate: boolean; Sit: boolean; PlatformStand: boolean; DisplayName: string; readonly MoveDirection: Vector3; readonly RootPart: BasePart | undefined;
	readonly FloorMaterial: Enum.Material; readonly RigType: Enum.HumanoidRigType;
	readonly Died: RBXScriptSignal<() => void>;
	readonly HealthChanged: RBXScriptSignal<(health: number) => void>;
	readonly Running: RBXScriptSignal<(speed: number) => void>;
	readonly Jumping: RBXScriptSignal<(active: boolean) => void>;
	readonly StateChanged: RBXScriptSignal<(old: Enum.HumanoidStateType, newState: Enum.HumanoidStateType) => void>;
	readonly MoveToFinished: RBXScriptSignal<(reached: boolean) => void>;
	TakeDamage(amount: number): void; MoveTo(location: Vector3, part?: BasePart): void; Move(direction: Vector3, relativeToCamera?: boolean): void;
	ChangeState(state: Enum.HumanoidStateType): void; GetState(): Enum.HumanoidStateType; SetStateEnabled(state: Enum.HumanoidStateType, enabled: boolean): void;
	EquipTool(tool: Tool): void; UnequipTools(): void; ApplyDescription(description: Instance): void;
}
interface Player extends Instance {
	readonly UserId: number; DisplayName: string; Character: Model | undefined; Team: Team | undefined; TeamColor: BrickColor; Neutral: boolean;
	readonly AccountAge: number; readonly MembershipType: Enum.MembershipType; RespawnLocation: SpawnLocation | undefined; CameraMaxZoomDistance: number;
	readonly CharacterAdded: RBXScriptSignal<(character: Model) => void>;
	readonly CharacterRemoving: RBXScriptSignal<(character: Model) => void>;
	readonly Chatted: RBXScriptSignal<(message: string) => void>;
	Kick(message?: string): void; LoadCharacter(): void; GetMouse(): Mouse; IsInGroup(groupId: number): boolean; GetRankInGroup(groupId: number): number; GetRoleInGroup(groupId: number): string;
	FindFirstChild(name: "leaderstats"): Folder | undefined; FindFirstChild(name: string, recursive?: boolean): Instance | undefined;
	WaitForChild(name: "PlayerGui"): PlayerGui; WaitForChild(name: "Backpack"): Backpack; WaitForChild(name: string): Instance;
}
interface Mouse extends Instance { readonly Hit: CFrame; readonly Target: BasePart | undefined; readonly X: number; readonly Y: number; Icon: string; readonly Button1Down: RBXScriptSignal<() => void>; readonly Button1Up: RBXScriptSignal<() => void>; }
interface Team extends Instance { TeamColor: BrickColor; AutoAssignable: boolean; GetPlayers(): Array<Player>; }
interface PlayerGui extends Instance { ScreenOrientation: Enum.ScreenOrientation; readonly CurrentScreenOrientation: Enum.ScreenOrientation; SelectionImageObject: GuiObject | undefined; GetTopbarTransparency(): number; SetTopbarTransparency(transparency: number): void; }
interface Backpack extends Instance {}
interface Camera extends PVInstance {
	CFrame: CFrame; Focus: CFrame; FieldOfView: number; CameraType: Enum.CameraType; CameraSubject: Instance | undefined; readonly ViewportSize: Vector2;
	ScreenPointToRay(x: number, y: number, depth?: number): Ray; ViewportPointToRay(x: number, y: number, depth?: number): Ray; WorldToViewportPoint(point: Vector3): LuaTuple<[Vector3, boolean]>; WorldToScreenPoint(point: Vector3): LuaTuple<[Vector3, boolean]>;
}
interface Sound extends Instance {
	SoundId: string; Volume: number; Playing: boolean; Looped: boolean; PlaybackSpeed: number; TimePosition: number; readonly TimeLength: number; readonly IsPlaying: boolean; RollOffMaxDistance: number;
	Play(): void; Stop(): void; Pause(): void; Resume(): void;
	readonly Ended: RBXScriptSignal<(soundId: string) => void>; readonly Played: RBXScriptSignal<(soundId: string) => void>;
}
interface RemoteEvent<T extends Callback = Callback> extends Instance {
	FireServer(...args: Parameters<T>): void; FireClient(player: Player, ...args: Array<unknown>): void; FireAllClients(...args: Array<unknown>): void;
	readonly OnServerEvent: RBXScriptSignal<(player: Player, ...args: Array<unknown>) => void>;
	readonly OnClientEvent: RBXScriptSignal<T>;
}
interface UnreliableRemoteEvent<T extends Callback = Callback> extends RemoteEvent<T> {}
interface RemoteFunction<T extends Callback = Callback> extends Instance {
	InvokeServer(...args: Parameters<T>): ReturnType<T>; InvokeClient(player: Player, ...args: Array<unknown>): unknown;
	OnServerInvoke: ((player: Player, ...args: Array<unknown>) => void) | undefined; OnClientInvoke: T | undefined;
}
interface BindableEvent<T extends Callback = Callback> extends Instance { Fire(...args: Parameters<T>): void; readonly Event: RBXScriptSignal<T>; }
interface BindableFunction<T extends Callback = Callback> extends Instance { Invoke(...args: Parameters<T>): ReturnType<T>; OnInvoke: T | undefined; }
interface ValueBase extends Instance {}
interface IntValue extends ValueBase { Value: number; readonly Changed: RBXScriptSignal<(value: number) => void>; }
interface NumberValue extends ValueBase { Value: number; readonly Changed: RBXScriptSignal<(value: number) => void>; }
interface StringValue extends ValueBase { Value: string; readonly Changed: RBXScriptSignal<(value: string) => void>; }
interface BoolValue extends ValueBase { Value: boolean; readonly Changed: RBXScriptSignal<(value: boolean) => void>; }
interface ObjectValue extends ValueBase { Value: Instance | undefined; readonly Changed: RBXScriptSignal<(value: Instance | undefined) => void>; }
interface LuaSourceContainer extends Instance {}
interface Script extends LuaSourceContainer { Enabled: boolean; }
interface LocalScript extends Script {}
interface ModuleScript extends LuaSourceContainer {}
interface GuiBase2d extends Instance { readonly AbsolutePosition: Vector2; readonly AbsoluteSize: Vector2; readonly AbsoluteRotation: number; }
interface GuiObject extends GuiBase2d {
	Position: UDim2; Size: UDim2; AnchorPoint: Vector2; Rotation: number; Visible: boolean; ZIndex: number; LayoutOrder: number; ClipsDescendants: boolean;
	BackgroundColor3: Color3; BackgroundTransparency: number; BorderSizePixel: number; AutomaticSize: Enum.AutomaticSize; Active: boolean; Interactable: boolean;
	readonly MouseEnter: RBXScriptSignal<(x: number, y: number) => void>; readonly MouseLeave: RBXScriptSignal<(x: number, y: number) => void>;
	readonly InputBegan: RBXScriptSignal<(input: InputObject) => void>; readonly InputEnded: RBXScriptSignal<(input: InputObject) => void>;
	TweenPosition(endPosition: UDim2, easingDirection?: Enum.EasingDirection, easingStyle?: Enum.EasingStyle, time?: number, override?: boolean, callback?: (status: Enum.TweenStatus) => void): boolean;
	TweenSize(endSize: UDim2, easingDirection?: Enum.EasingDirection, easingStyle?: Enum.EasingStyle, time?: number, override?: boolean, callback?: (status: Enum.TweenStatus) => void): boolean;
}
interface Frame extends GuiObject {}
interface ScrollingFrame extends GuiObject { CanvasSize: UDim2; CanvasPosition: Vector2; ScrollBarThickness: number; AutomaticCanvasSize: Enum.AutomaticSize; }
interface TextObject { Text: string; TextColor3: Color3; TextSize: number; TextScaled: boolean; TextWrapped: boolean; RichText: boolean; Font: Enum.Font; FontFace: Font; TextTransparency: number; TextXAlignment: Enum.TextXAlignment; TextYAlignment: Enum.TextYAlignment; readonly TextBounds: Vector2; }
interface GuiButton extends GuiObject {
	AutoButtonColor: boolean; Selected: boolean; Modal: boolean;
	readonly Activated: RBXScriptSignal<(input: InputObject, clickCount: number) => void>;
	readonly MouseButton1Click: RBXScriptSignal<() => void>; readonly MouseButton1Down: RBXScriptSignal<(x: number, y: number) => void>; readonly MouseButton1Up: RBXScriptSignal<(x: number, y: number) => void>;
	readonly MouseButton2Click: RBXScriptSignal<() => void>;
}
interface TextLabel extends GuiObject, TextObject {}
interface TextButton extends GuiButton, TextObject {}
interface TextBox extends GuiObject, TextObject { PlaceholderText: string; ClearTextOnFocus: boolean; MultiLine: boolean; CaptureFocus(): void; ReleaseFocus(): void; IsFocused(): boolean;
	readonly FocusLost: RBXScriptSignal<(enterPressed: boolean, input: InputObject) => void>; readonly Focused: RBXScriptSignal<() => void>; }
interface ImageObject { Image: string; ImageColor3: Color3; ImageTransparency: number; ScaleType: Enum.ScaleType; ImageRectOffset: Vector2; ImageRectSize: Vector2; }
interface ImageLabel extends GuiObject, ImageObject {}
interface ImageButton extends GuiButton, ImageObject {}
interface LayerCollector extends GuiBase2d { Enabled: boolean; ResetOnSpawn: boolean; ZIndexBehavior: Enum.ZIndexBehavior; }
interface ScreenGui extends LayerCollector { IgnoreGuiInset: boolean; DisplayOrder: number; }
interface BillboardGui extends LayerCollector { Adornee: Instance | undefined; AlwaysOnTop: boolean; Size: UDim2; StudsOffset: Vector3; MaxDistance: number; }
interface SurfaceGui extends LayerCollector { Adornee: Instance | undefined; Face: Enum.NormalId; AlwaysOnTop: boolean; PixelsPerStud: number; }
interface UICorner extends Instance { CornerRadius: UDim; }
interface UIStroke extends Instance { Color: Color3; Thickness: number; Transparency: number; ApplyStrokeMode: Enum.ApplyStrokeMode; }
interface UIListLayout extends Instance { Padding: UDim; FillDirection: Enum.FillDirection; SortOrder: Enum.SortOrder; HorizontalAlignment: Enum.HorizontalAlignment; VerticalAlignment: Enum.VerticalAlignment; readonly AbsoluteContentSize: Vector2; }
interface UIPadding extends Instance { PaddingTop: UDim; PaddingBottom: UDim; PaddingLeft: UDim; PaddingRight: UDim; }
interface UIGradient extends Instance { Color: ColorSequence; Transparency: NumberSequence; Rotation: number; Offset: Vector2; }
interface Tool extends Instance { Enabled: boolean; RequiresHandle: boolean; CanBeDropped: boolean; ToolTip: string; TextureId: string; Grip: CFrame;
	readonly Activated: RBXScriptSignal<() => void>; readonly Deactivated: RBXScriptSignal<() => void>; readonly Equipped: RBXScriptSignal<(mouse: Mouse) => void>; readonly Unequipped: RBXScriptSignal<() => void>; }
interface Attachment extends Instance { Position: Vector3; CFrame: CFrame; Orientation: Vector3; readonly WorldPosition: Vector3; readonly WorldCFrame: CFrame; Visible: boolean; }
interface ParticleEmitter extends Instance { Enabled: boolean; Rate: number; Lifetime: NumberRange; Speed: NumberRange; Color: ColorSequence; Size: NumberSequence; Transparency: NumberSequence; Texture: string; Emit(count?: number): void; Clear(): void; }
interface PointLight extends Instance { Brightness: number; Color: Color3; Range: number; Shadows: boolean; Enabled: boolean; }
interface ProximityPrompt extends Instance {
	ActionText: string; ObjectText: string; HoldDuration: number; MaxActivationDistance: number; KeyboardKeyCode: Enum.KeyCode; RequiresLineOfSight: boolean; Enabled: boolean;
	readonly Triggered: RBXScriptSignal<(player: Player) => void>; readonly TriggerEnded: RBXScriptSignal<(player: Player) => void>;
	readonly PromptButtonHoldBegan: RBXScriptSignal<(player: Player) => void>; readonly PromptButtonHoldEnded: RBXScriptSignal<(player: Player) => void>;
}
interface ClickDetector extends Instance { MaxActivationDistance: number; CursorIcon: string; readonly MouseClick: RBXScriptSignal<(player: Player) => void>; readonly MouseHoverEnter: RBXScriptSignal<(player: Player) => void>; readonly MouseHoverLeave: RBXScriptSignal<(player: Player) => void>; }
interface Animation extends Instance { AnimationId: string; }
interface Animator extends Instance { LoadAnimation(animation: Animation): AnimationTrack; GetPlayingAnimationTracks(): Array<AnimationTrack>; }
interface AnimationTrack extends Instance {
	readonly IsPlaying: boolean; readonly Length: number; readonly Speed: number; Looped: boolean; Priority: Enum.AnimationPriority; TimePosition: number;
	Play(fadeTime?: number, weight?: number, speed?: number): void; Stop(fadeTime?: number): void; AdjustSpeed(speed?: number): void; AdjustWeight(weight?: number, fadeTime?: number): void;
	GetMarkerReachedSignal(name: string): RBXScriptSignal<(param: string) => void>;
	readonly Stopped: RBXScriptSignal<() => void>; readonly Ended: RBXScriptSignal<() => void>; readonly DidLoop: RBXScriptSignal<() => void>;
}
interface Tween extends Instance { readonly PlaybackState: Enum.PlaybackState; Play(): void; Pause(): void; Cancel(): void; readonly Completed: RBXScriptSignal<(state: Enum.PlaybackState) => void>; }
interface WeldConstraint extends Instance { Part0: BasePart | undefined; Part1: BasePart | undefined; Enabled: boolean; }
interface JointInstance extends Instance { Part0: BasePart | undefined; Part1: BasePart | undefined; C0: CFrame; C1: CFrame; Enabled: boolean; }
interface Weld extends JointInstance {}
interface Motor6D extends JointInstance { Transform: CFrame; MaxVelocity: number; }
interface Highlight extends Instance { Adornee: Instance | undefined; FillColor: Color3; FillTransparency: number; OutlineColor: Color3; OutlineTransparency: number; DepthMode: Enum.HighlightDepthMode; Enabled: boolean; }
interface Decal extends Instance { Texture: string; Color3: Color3; Transparency: number; Face: Enum.NormalId; }
interface Texture extends Decal { StudsPerTileU: number; StudsPerTileV: number; }
interface GlobalDataStore extends Instance {
	GetAsync<T = unknown>(key: string): LuaTuple<[T | undefined, DataStoreKeyInfo]>;
	SetAsync(key: string, value?: unknown, userIds?: Array<number>, options?: unknown): string;
	UpdateAsync<T = unknown>(key: string, transform: (oldValue: T | undefined, keyInfo: DataStoreKeyInfo | undefined) => LuaTuple<[T, Array<number>?, object?]> | T | undefined): LuaTuple<[T | undefined, DataStoreKeyInfo]>;
	RemoveAsync<T = unknown>(key: string): LuaTuple<[T | undefined, DataStoreKeyInfo | undefined]>;
	IncrementAsync(key: string, delta?: number): number;
}
interface DataStoreKeyInfo { readonly CreatedTime: number; readonly UpdatedTime: number; readonly Version: string; GetUserIds(): Array<number>; GetMetadata(): object; }
interface DataStore extends GlobalDataStore {}
interface OrderedDataStore extends GlobalDataStore { GetSortedAsync(ascending: boolean, pageSize: number, minValue?: number, maxValue?: number): Pages; }
interface Pages extends Instance { readonly IsFinished: boolean; GetCurrentPage(): Array<{ key: string; value: unknown }>; AdvanceToNextPageAsync(): void; }
interface Path extends Instance { readonly Status: Enum.PathStatus; ComputeAsync(start: Vector3, finish: Vector3): void; GetWaypoints(): Array<PathWaypoint>; readonly Blocked: RBXScriptSignal<(blockedWaypointIndex: number) => void>; }
interface PathWaypoint { readonly Position: Vector3; readonly Action: Enum.PathWaypointAction; readonly Label: string; }

interface ServiceProvider extends Instance {
	GetService<T extends keyof Services>(service: T): Services[T];
	FindService<T extends keyof Services>(service: T): Services[T] | undefined;
}
interface DataModel extends ServiceProvider {
	readonly PlaceId: number; readonly GameId: number; readonly JobId: string; readonly PlaceVersion: number; readonly CreatorId: number; readonly PrivateServerId: string; readonly PrivateServerOwnerId: number;
	BindToClose(callback: () => void): void; IsLoaded(): boolean; readonly Loaded: RBXScriptSignal<() => void>;
}
interface Players extends Instance {
	readonly LocalPlayer: Player; MaxPlayers: number;
	readonly PlayerAdded: RBXScriptSignal<(player: Player) => void>;
	readonly PlayerRemoving: RBXScriptSignal<(player: Player) => void>;
	GetPlayers(): Array<Player>; GetPlayerFromCharacter(character: Model): Player | undefined; GetPlayerByUserId(userId: number): Player | undefined;
	GetUserIdFromNameAsync(name: string): number; GetNameFromUserIdAsync(userId: number): string;
	GetUserThumbnailAsync(userId: number, thumbnailType: Enum.ThumbnailType, thumbnailSize: Enum.ThumbnailSize): LuaTuple<[string, boolean]>;
}
interface RunService extends Instance {
	readonly Heartbeat: RBXScriptSignal<(deltaTime: number) => void>; readonly RenderStepped: RBXScriptSignal<(deltaTime: number) => void>;
	readonly Stepped: RBXScriptSignal<(time: number, deltaTime: number) => void>; readonly PreRender: RBXScriptSignal<(deltaTime: number) => void>;
	readonly PreSimulation: RBXScriptSignal<(deltaTime: number) => void>; readonly PostSimulation: RBXScriptSignal<(deltaTime: number) => void>;
	IsServer(): boolean; IsClient(): boolean; IsStudio(): boolean; IsRunning(): boolean;
	BindToRenderStep(name: string, priority: number, callback: (deltaTime: number) => void): void; UnbindFromRenderStep(name: string): void;
}
interface UserInputService extends Instance {
	readonly InputBegan: RBXScriptSignal<(input: InputObject, gameProcessedEvent: boolean) => void>;
	readonly InputEnded: RBXScriptSignal<(input: InputObject, gameProcessedEvent: boolean) => void>;
	readonly InputChanged: RBXScriptSignal<(input: InputObject, gameProcessedEvent: boolean) => void>;
	readonly JumpRequest: RBXScriptSignal<() => void>;
	MouseBehavior: Enum.MouseBehavior; MouseIconEnabled: boolean; readonly TouchEnabled: boolean; readonly KeyboardEnabled: boolean; readonly GamepadEnabled: boolean; readonly MouseEnabled: boolean;
	IsKeyDown(keyCode: Enum.KeyCode): boolean; IsMouseButtonPressed(button: Enum.UserInputType): boolean; GetMouseLocation(): Vector2; GetMouseDelta(): Vector2; GetLastInputType(): Enum.UserInputType;
}
interface TweenService extends Instance {
	Create<T extends Instance>(instance: T, tweenInfo: TweenInfo, propertyTable: Partial<{ [K in keyof T]: T[K] }>): Tween;
	GetValue(alpha: number, easingStyle: Enum.EasingStyle, easingDirection: Enum.EasingDirection): number;
}
interface Workspace extends Model {
	readonly CurrentCamera: Camera | undefined; Gravity: number; FallenPartsDestroyHeight: number; readonly DistributedGameTime: number;
	Raycast(origin: Vector3, direction: Vector3, raycastParams?: RaycastParams): RaycastResult | undefined;
	Spherecast(position: Vector3, radius: number, direction: Vector3, params?: RaycastParams): RaycastResult | undefined;
	Blockcast(cframe: CFrame, size: Vector3, direction: Vector3, params?: RaycastParams): RaycastResult | undefined;
	GetPartBoundsInBox(cframe: CFrame, size: Vector3, overlapParams?: OverlapParams): Array<BasePart>;
	GetPartBoundsInRadius(position: Vector3, radius: number, overlapParams?: OverlapParams): Array<BasePart>;
	GetPartsInPart(part: BasePart, overlapParams?: OverlapParams): Array<BasePart>;
	GetServerTimeNow(): number;
}
interface DataStoreService extends Instance { GetDataStore(name: string, scope?: string): DataStore; GetOrderedDataStore(name: string, scope?: string): OrderedDataStore; GetGlobalDataStore(): GlobalDataStore; }
interface HttpService extends Instance {
	HttpEnabled: boolean; JSONEncode(input: unknown): string; JSONDecode(input: string): unknown; GenerateGUID(wrapInCurlyBraces?: boolean): string; UrlEncode(input: string): string;
	GetAsync(url: string, nocache?: boolean, headers?: Record<string, string>): string; PostAsync(url: string, data: string, contentType?: Enum.HttpContentType, compress?: boolean, headers?: Record<string, string>): string;
	RequestAsync(options: { Url: string; Method?: string; Headers?: Record<string, string>; Body?: string }): { Success: boolean; StatusCode: number; StatusMessage: string; Headers: Record<string, string>; Body: string };
}
interface MarketplaceService extends Instance {
	PromptProductPurchase(player: Player, productId: number): void; PromptGamePassPurchase(player: Player, gamePassId: number): void;
	UserOwnsGamePassAsync(userId: number, gamePassId: number): boolean; GetProductInfo(assetId: number, infoType?: Enum.InfoType): object;
	ProcessReceipt: ((receiptInfo: { PlayerId: number; ProductId: number; PurchaseId: string; CurrencySpent: number; PlaceIdWherePurchased: number }) => Enum.ProductPurchaseDecision) | undefined;
	readonly PromptGamePassPurchaseFinished: RBXScriptSignal<(player: Player, gamePassId: number, wasPurchased: boolean) => void>;
}
interface CollectionService extends Instance {
	GetTagged(tag: string): Array<Instance>; AddTag(instance: Instance, tag: string): void; AddTag(tag: string): void; RemoveTag(instance: Instance, tag: string): void; RemoveTag(tag: string): void;
	HasTag(instance: Instance, tag: string): boolean; HasTag(tag: string): boolean; GetTags(instance: Instance): Array<string>; GetTags(): Array<string>; GetInstanceAddedSignal(tag: string): RBXScriptSignal<(instance: Instance) => void>; GetInstanceRemovedSignal(tag: string): RBXScriptSignal<(instance: Instance) => void>;
}
interface Debris extends Instance { AddItem(item: Instance, lifetime?: number): void; }
interface ReplicatedStorage extends Instance {}
interface ServerStorage extends Instance {}
interface ServerScriptService extends Instance {}
interface SoundService extends Instance { PlayLocalSound(sound: Sound): void; }
interface Lighting extends Instance { ClockTime: number; TimeOfDay: string; Brightness: number; Ambient: Color3; OutdoorAmbient: Color3; FogEnd: number; FogColor: Color3; GlobalShadows: boolean; GetMinutesAfterMidnight(): number; SetMinutesAfterMidnight(minutes: number): void; }
interface StarterGui extends Instance { SetCore(parameterName: string, value: unknown): void; GetCore(parameterName: string): unknown; SetCoreGuiEnabled(coreGuiType: Enum.CoreGuiType, enabled: boolean): void; }
interface PathfindingService extends Instance { CreatePath(agentParameters?: { AgentRadius?: number; AgentHeight?: number; AgentCanJump?: boolean; AgentCanClimb?: boolean; WaypointSpacing?: number; Costs?: Record<string, number> }): Path; }
interface ContextActionService extends Instance {
	BindAction(actionName: string, functionToBind: (actionName: string, state: Enum.UserInputState, inputObject: InputObject) => Enum.ContextActionResult | void, createTouchButton: boolean, ...inputTypes: Array<Enum.KeyCode | Enum.UserInputType>): void;
	UnbindAction(actionName: string): void;
}
interface TeleportService extends Instance { TeleportAsync(placeId: number, players: Array<Player>, teleportOptions?: Instance): Instance; ReserveServer(placeId: number): LuaTuple<[string, string]>; }

declare const game: DataModel;
declare const workspace: Workspace;
declare const script: LuaSourceContainer;
declare const plugin: Instance;
`;

  CE.rbxtsBuildTypes = buildBuiltinTypes;
  CE.rbxtsCoreDts = CORE_DTS;

  CE.registerRobloxTS = function (monaco) {
    const ts = monaco.languages.typescript;
    const defaults = ts.typescriptDefaults;
    const state = { mode: 'builtin', libs: [], projectRoot: null };
    CE.rbxtsState = state;

    const builtinOptions = {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      lib: ['esnext'],
      strict: true,
      allowNonTsExtensions: true,
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'React.createElement',
      jsxFragmentFactory: 'React.Fragment',
      downlevelIteration: true,
      noEmit: true
    };

    let builtinLib = null;
    function useBuiltin(semantic) {
      for (const d of state.libs) d.dispose();
      state.libs = [];
      if (!builtinLib) builtinLib = buildBuiltinTypes();
      state.libs.push(defaults.addExtraLib(builtinLib, 'file:///__roblox__/roblox.d.ts'));
      defaults.setCompilerOptions(builtinOptions);
      defaults.setDiagnosticsOptions({ noSemanticValidation: !semantic, noSyntaxValidation: false, diagnosticCodesToIgnore: [2792, 2307, 7016] });
      state.mode = 'builtin';
    }
    defaults.setEagerModelSync(true);
    useBuiltin(false);

    CE.rbxtsUseBuiltin = useBuiltin;

    /**
     * Load real typings from a project's node_modules/@rbxts. `readDts` is an async iterator
     * yielding {path, content} for every relevant file (paths relative to project root).
     */
    CE.rbxtsUseProject = async function (files, tsconfig) {
      for (const d of state.libs) d.dispose();
      state.libs = [];
      for (const f of files) state.libs.push(defaults.addExtraLib(f.content, 'file:///' + f.path));
      const opts = Object.assign({}, builtinOptions, { noLib: true });
      delete opts.lib;
      const co = (tsconfig && tsconfig.compilerOptions) || {};
      for (const k of ['strict', 'noImplicitAny', 'strictNullChecks', 'jsxFactory', 'jsxFragmentFactory', 'experimentalDecorators', 'allowSyntheticDefaultImports']) {
        if (co[k] !== undefined) opts[k] = co[k];
      }
      if (typeof co.jsx === 'string' && /react-jsx/.test(co.jsx)) opts.jsx = ts.JsxEmit.ReactJSX;
      defaults.setCompilerOptions(opts);
      defaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [2792] });
      state.mode = 'project';
    };

    // roblox-ts snippets
    const K = monaco.languages.CompletionItemKind;
    const SNIP = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
    const SNIPPETS = [
      ['services', 'import { ${1:Players, ReplicatedStorage, RunService} } from "@rbxts/services";', 'Import Roblox services'],
      ['playeradded', ['Players.PlayerAdded.Connect((player) => {', '\t$0', '});'], 'Player joined'],
      ['characteradded', ['player.CharacterAdded.Connect((character) => {', '\tconst humanoid = character.WaitForChild("Humanoid") as Humanoid;', '\t$0', '});'], 'Character spawned'],
      ['connect', ['${1:signal}.Connect((${2}) => {', '\t$0', '});'], 'Connect to an event'],
      ['remote', ['const ${1:remote} = ReplicatedStorage.WaitForChild("${2:RemoteEvent}") as RemoteEvent;', '${1:remote}.OnServerEvent.Connect((player, ${3:...args}) => {', '\t$0', '});'], 'RemoteEvent server handler'],
      ['heartbeat', ['RunService.Heartbeat.Connect((dt) => {', '\t$0', '});'], 'Per-frame loop'],
      ['newinstance', ['const ${1:part} = new Instance("${2:Part}");', '${1:part}.Name = "${3:$2}";', '$0', '${1:part}.Parent = ${4:Workspace};'], 'Create an Instance'],
      ['tween', ['TweenService.Create(${1:instance}, new TweenInfo(${2:1}, Enum.EasingStyle.${3:Quad}, Enum.EasingDirection.${4:Out}), {', '\t${5:Transparency}: ${6:1},', '}).Play();'], 'Create and play a tween'],
      ['forrange', ['for (const ${1:i} of $range(${2:1}, ${3:10})) {', '\t$0', '}'], '$range loop'],
      ['class', ['export class ${1:Name} {', '\tconstructor(${2}) {', '\t\t$0', '\t}', '}'], 'Class'],
      ['component', ['import React from "@rbxts/react";', '', 'interface ${1:Name}Props {', '\t${2:text}: string;', '}', '', 'export function ${1:Name}({ ${2:text} }: ${1:Name}Props) {', '\treturn (', '\t\t<frame Size={UDim2.fromScale(1, 1)} BackgroundTransparency={1}>', '\t\t\t<textlabel Text={${2:text}} Size={UDim2.fromOffset(200, 50)} />', '\t\t</frame>', '\t);', '}'], '@rbxts/react component'],
      ['flamework-component', ['import { Component, BaseComponent } from "@flamework/components";', '', '@Component({ tag: "${1:Tag}" })', 'export class ${2:Name} extends BaseComponent<{}, ${3:BasePart}> {', '\tonStart() {', '\t\t$0', '\t}', '}'], 'Flamework component']
    ];
    const provider = {
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position);
        const line = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
        if (/[.\w$]$/.test(line.trimEnd()) && /\.\s*$/.test(line)) return { suggestions: [] };
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
        return {
          suggestions: SNIPPETS.map(([label, body, doc]) => ({
            label, kind: K.Snippet, detail: doc + ' (roblox-ts)', insertText: Array.isArray(body) ? body.join('\n') : body, insertTextRules: SNIP, range, sortText: 'zz' + label
          }))
        };
      }
    };
    monaco.languages.registerCompletionItemProvider('typescript', provider);
  };
})();
