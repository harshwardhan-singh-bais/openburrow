# Homebrew formula for OpenBurrow (roadmap item 254).
#
# Source builds use the checked-out workspace's own `uv build`, so the formula
# installs the same 11 workspace wheels every other distribution ships rather
# than depending on a separate PyPI mirroring step. `uv` resolves third-party
# dependencies from PyPI during install; users who need an offline install
# should follow the wheelhouse path in docs/deployment/README.md.
class Openburrow < Formula
  include Language::Python::Virtualenv

  desc "Terminal-native, protocol-grounded multi-harness agent collaboration platform"
  homepage "https://github.com/openburrow/openburrow"
  url "https://github.com/openburrow/openburrow.git",
      tag: "v0.1.0",
      revision: "67ea0594df3a0aac61b28a068d36f4e0088c8a71"
  license "Apache-2.0"
  head "https://github.com/openburrow/openburrow.git", branch: "main"

  depends_on "python@3.12"
  depends_on "uv"

  def install
    system "uv", "build", "--all", "--out-dir", "dist"
    venv = virtualenv_create(libexec, "python3.12")
    system "uv", "pip", "install",
           "--python", venv.python,
           "--find-links", "dist",
           "openburrow-cli==#{version}"
    bin.install_symlink libexec/"bin/burrow"
  end

  def caveats
    <<~EOS
      OpenBurrow needs a coding-agent harness to run lanes. Run:
        burrow doctor
      and then:
        burrow init
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/burrow --version")
  end
end
