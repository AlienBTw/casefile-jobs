// Opens the app's menus from the top bar, and takes its colours from main.ts.
for (const button of document.querySelectorAll("button[data-menu]")) {
  button.addEventListener("click", () => {
    const { left, bottom } = button.getBoundingClientRect();
    window.bar.openMenu(Number(button.dataset.menu), Math.round(left), Math.round(bottom));
  });
}

const person = document.getElementById("person");
person.addEventListener("click", () => {
  const { left, bottom } = person.getBoundingClientRect();
  window.bar.openPeople(Math.round(left), Math.round(bottom));
});
window.bar.onPerson((name) => {
  person.textContent = name ?? "";
  person.title = name ? `${name} is using Casefile Jobs` : "";
  person.hidden = !name;
});

window.bar.onColors(({ background, ink }) => {
  document.body.style.setProperty("--bar", background);
  document.body.style.setProperty("--bar-ink", ink);
});
