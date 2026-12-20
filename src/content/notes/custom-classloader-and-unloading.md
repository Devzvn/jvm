---
title: 自定义类加载器与类卸载
section: 类加载机制
order: 12
description: 写一个能用的加载器，看懂热替换，并用日志验证类到底有没有被卸载。
published: false
---

## 什么时候需要自己写

四种典型需求，都不复杂：

- **隔离**：插件之间依赖版本冲突，各用各的加载器，互相不可见。
- **热替换**：规则、脚本、模板改了要生效，不想重启进程。
- **非文件来源**：字节码在网络、数据库、加密文件里，需要解出来再定义。
- **改加载规则**：比如先从本地目录找，找不到再走父加载器。

这四种需求对应的都是同一件事：**决定字节流从哪来**。其余阶段（验证、准备、解析、初始化）仍然由虚拟机完成。

原稿把动机列得更细，值得完整保留：

- **隔离加载类**：在框架内做中间件与应用的模块隔离，把类加载到不同环境。阿里内部的某容器框架就通过自定义加载器，确保应用依赖的 jar 不影响中间件运行时用的 jar；Tomcat 也自定义了好几种类加载器，隔离同一台服务器上的不同应用。这类问题在术语上叫"类的仲裁"，表现出来就是类冲突。
- **修改类加载的方式**：类的加载模型并非强制，除 Bootstrap 外，其他加载不一定要引入，可以按需动态加载。
- **扩展加载源**：从数据库、网络，甚至电视机机顶盒加载。
- **防止源码泄露**：Java 代码容易被编译和篡改，可以对字节码加密，再用自定义加载器解密还原。
- **实现进程内隔离**：两个模块依赖同一个类库的不同版本，分别由不同容器加载就能互不干扰。这方面集大成者是 Java EE、OSGi、JPMS。
- **从不同数据源获取类定义**：比如网络数据源，或者自己操纵字节码动态修改、生成类型。

有一条**必须记住的副作用**：用不同加载器加载不同功能模块，一般会提高安全性；但一旦涉及 Java 类型转换，加载器反而会带来麻烦——**只有两个类型由同一个加载器加载，才能互相转换**，否则转换时抛异常。

本文基于 **JDK 25 LTS** 的 HotSpot。文中的编译与运行结果来自本机 `java 17.0.17`；类加载器 API 与卸载行为在 25 上一致，日志参数从 JDK 9 起统一为 `-Xlog`。

## 覆盖 `findClass`，不要覆盖 `loadClass`

`ClassLoader` 里两个方法最容易被弄混：

| 方法 | 作用 | 是否该覆盖 |
| --- | --- | --- |
| `loadClass` | 查缓存 → 委派父类 → 调 `findClass` | 一般不该 |
| `findClass` | 自己按规则找字节流并 `defineClass` | 该覆盖这个 |

覆盖 `loadClass` 会把委派逻辑一起改掉；覆盖 `findClass` 只是接在委派失败之后，保留双亲委派。JDK 1.2 之后官方就建议后者。

原稿的对比说得很清楚：两种做法本质上差不多，因为 `loadClass` 最终也会调用 `findClass`。但从逻辑上讲，最好不要直接修改 `loadClass` 的内部逻辑——**那里是实现双亲委派模型的地方，擅自修改会破坏模型**，而且重写时还得把委派代码重复写一遍。只在 `findClass` 里按类名查找、返回 `Class` 引用，是在委派框架内做小范围改动，既稳定又省代码。

两点补充：

- 自定义加载器的**父加载器默认是系统类加载器**（调用 `super()` 时）。
- JVM 中所有类的加载最终都会走 `ClassLoader.loadClass(String)`，连 JDK 核心类库也不例外——除非自定义加载器重写了它。

原稿给出的实现用的是 `BufferedInputStream` + `ByteArrayOutputStream`，和上面用 `Files.readAllBytes` 的版本等价，只是更啰嗦：

```java
public class MyClassLoader extends ClassLoader {
    private String path;

    public MyClassLoader(String path) {
        this.path = path;                       // 父加载器默认为系统类加载器
    }

    public MyClassLoader(ClassLoader parent, String path) {
        super(parent);
        this.path = path;
    }

    @Override
    protected Class<?> findClass(String name) throws ClassNotFoundException {
        BufferedInputStream bis = null;
        ByteArrayOutputStream baos = null;
        try {
            String fileName = path + name + ".class";
            bis = new BufferedInputStream(new FileInputStream(fileName));
            baos = new ByteArrayOutputStream();
            int len;
            byte[] data = new byte[1024];
            while ((len = bis.read(data)) != -1) {
                baos.write(data, 0, len);
            }
            byte[] bytes = baos.toByteArray();
            return defineClass(null, bytes, 0, bytes.length);
        } catch (IOException e) {
            e.printStackTrace();
        } finally {
            try {
                if (baos != null) baos.close();
                if (bis != null) bis.close();
            } catch (IOException e) {
                e.printStackTrace();
            }
        }
        return null;
    }
}
```

用它加载一个类，打印加载器和父加载器：

```java
MyClassLoader myClassLoader = new MyClassLoader(path);
Class<?> demo1 = myClassLoader.loadClass("Demo1");
System.out.println(demo1.getClassLoader().getClass().getName());
System.out.println(demo1.getClassLoader().getParent());
```

<div class="run-result">
<p>运行结果</p>
<pre><code>cn.icanci.classloader.MyClassLoader
sun.misc.Launcher$AppClassLoader@18b4aac2</code></pre>
</div>

第二行在 JDK 9 之后会变成 `jdk.internal.loader.ClassLoaders$AppClassLoader@...`，这是类名变更，不是行为变化。

一个能用的目录加载器，二十行：

```java
import java.nio.file.Files;
import java.nio.file.Path;

public class Loader extends ClassLoader {
    private final Path dir;

    public Loader(Path dir) {
        super(null);           // 父加载器设为 null
        this.dir = dir;
    }

    @Override
    protected Class<?> findClass(String name) throws ClassNotFoundException {
        try {
            byte[] bytes = Files.readAllBytes(dir.resolve(name + ".class"));
            return defineClass(name, bytes, 0, bytes.length);
        } catch (Exception e) {
            throw new ClassNotFoundException(name, e);
        }
    }
}
```

`super(null)` 这里要解释清楚，否则很容易误解：**父加载器为 `null` 不等于“不委派”**。`loadClass` 里 `parent == null` 时会调用 `findBootstrapClassOrNull`，也就是仍然先问启动类加载器。所以这个加载器加载的应用类看不见 classpath 上的其他类，但 `Object`、`String` 照样可用。

如果希望并行加载多个类而不互相阻塞，在静态块里加一句：

```java
static {
    registerAsParallelCapable();
}
```

没注册的加载器，`loadClass` 用一把全局锁，多线程加载不同类时会排队。

## 实测：同名类被判成两个类型

用两个 `Loader` 实例加载同一份 `SameName.class`：

```java
Class<?> c1 = new Loader(dir).loadClass("SameName");
Class<?> c2 = new Loader(dir).loadClass("SameName");
Object o = c1.getDeclaredConstructor().newInstance();
System.out.println("c1 == c2 ? " + (c1 == c2));
Class.forName("SameName").cast(o);
```

<div class="run-result">
<p>运行结果</p>
<pre><code>c1 == c2 ? false
java.lang.ClassCastException: Cannot cast SameName to SameName</code></pre>
</div>

报错信息本身就是最好的注解：两个 `SameName` 不是同一个类型。第 9 篇说过判等条件——全限定名相同、定义加载器相同——这里名字一样，加载器不同，所以不等。

生产上这条会以更隐蔽的形式出现：`cache.get(key)` 取回来的对象强转失败、`instanceof` 判断为 false、`HashMap` 的 key 明明是同一个类却取不到。看到“同名却转换失败”，先查加载器。

## 热替换是怎么做到的

既然同名类在不同加载器下互不相干，热替换的思路就很直接：**换加载器，而不是换类**。

1. 用加载器 L1 加载 `Rule`，创建实例、跑起来；
2. 改了 `Rule.class`；
3. 丢弃 L1 及其所有实例，用 L2 重新加载同名类。

旧类的元数据在 L1 被回收后随类一起卸载，新类在 L2 里是全新的类型。代价是**不能跨版本传对象**：L1 的 `Rule` 实例不能赋给 L2 的 `Rule` 变量，所以热替换一般走“重新构造 + 状态外置”，而不是原地替换一个活对象。

如果需求是“就地替换已加载类的字节码”，那是另一条路：`Instrumentation.redefineClasses`（Java Agent），限制是不能改字段和方法签名，只能改方法体。两者不要混为一谈。

## 类卸载的三个条件

类要被卸载，三件事必须同时成立：

1. 该类的所有实例都已被回收；
2. 该类的 `java.lang.Class` 对象没有被任何地方引用；
3. **加载它的类加载器已被回收**。

第三条是关键门槛。启动类加载器加载的类（`Object`、`String`）永不卸载；App 加载器在进程生命周期里通常也不会被回收，所以它加载的类同样不会卸载。真正能被卸载的，只有自定义加载器加载、且加载器本身已经不可达的类。

用日志验证最直接。测试程序让三轮循环各用一个新加载器，最后触发一次 GC：

```java
for (int i = 0; i < 3; i++) {
    Loader l = new Loader(Paths.get("."));
    Class<?> c = l.loadClass("SameName");
    System.out.println("round " + i + " -> " + c.getDeclaredConstructor().newInstance());
}
System.gc();
Thread.sleep(300);
```

```bash
java -Xlog:class+unload=info Test2
```

<div class="run-result">
<p>运行结果</p>
<pre><code>round 0 -&gt; SameName@404b9385
round 1 -&gt; SameName@15aeb7ab
round 2 -&gt; SameName@3feba861
[0.050s][info][class,unload] unloading class SameName 0x0000029449004800
[0.050s][info][class,unload] unloading class SameName 0x0000029449004000
[0.050s][info][class,unload] unloading class SameName 0x0000029449001000</code></pre>
</div>

三轮循环各用一个新加载器，交给 `System.gc()` 之后，三条卸载记录把三个 `SameName` 都回收了。JDK 9 之前对应的参数是 `-XX:+TraceClassUnloading`，现在统一日志接管了。

线上不方便重启的话，用 `jcmd <pid> GC.class_histogram` 看某个类还在不在，或者 `jcmd <pid> VM.classloader_stats` 看加载器的数量有没有只增不减。

## 泄漏：加载器为什么回收不掉

类卸载失败，几乎都是加载器被意外持有。常见的四个引用路径：

- **线程上下文类加载器**：线程池里的线程长期存活，TCCL 指向插件加载器，加载器就永远可达。
- **`ThreadLocal`**：值本身是插件里的对象，key 的弱引用救不了 value 对加载器的强引用。
- **静态字段**：JDBC 驱动注册、日志框架的静态持有，都会把加载器钉住。
- **未关闭的线程**：业务线程没有退出，栈帧里引用着插件对象。

症状是元空间持续增长，最终 `java.lang.OutOfMemoryError: Metaspace`。排查顺序：先看加载器数量是否随部署次数增长（`VM.classloader_stats`），再查线程栈里有没有引用旧加载器的帧，最后看静态注册表里有没有残留。

## Java 9 的两处变动

为了保证兼容性，JDK 9 没有从根本上改变三层架构和双亲委派，但为了模块化系统的顺利运行，有两处值得注意的变动。

**第一，扩展机制被移除。** 扩展类加载器出于向后兼容被保留，重命名为平台类加载器，可以通过 `ClassLoader.getPlatformClassLoader()` 获取。

JDK 9 基于模块化构建，原来的 `rt.jar` 和 `tools.jar` 被拆成数十个 JMOD 文件，Java 类库本身就满足了可扩展需求，`\lib\ext` 目录自然没了存在的必要。此前用这个目录或 `java.ext.dirs` 系统变量扩展 JDK 功能的机制，一并失效。

**第二，平台类加载器和应用程序类加载器都不再继承 `java.net.URLClassLoader`。** 现在启动、平台、应用三个加载器都继承 `jdk.internal.loader.BuiltinClassLoader`。

如果有程序直接依赖这种继承关系，或者依赖 `URLClassLoader` 的特定方法，代码很可能在 JDK 9 及更高版本上直接崩溃。这是升级 JDK 时最容易踩的一处兼容性坑——它不报编译错误，只在运行时某个 `instanceof URLClassLoader` 或 `getURLs()` 调用上炸掉。

## 这一篇的结论

- 自定义加载器只该覆盖 `findClass`，把字节流来源和 `defineClass` 接起来，委派逻辑留给 `loadClass`。
- `parent = null` 仍会问启动类加载器，核心类照样可用。
- 同名类在不同加载器下是不同类型，强转会抛“cannot cast X to X”。
- 热替换靠换加载器，不能跨版本传对象；改字节码要用 `Instrumentation.redefineClasses`。
- 类卸载的前提是加载器被回收，`-Xlog:class+unload` 可以验证。
- 加载器泄漏的四个常见源头：TCCL、`ThreadLocal`、静态注册、未退出线程。
